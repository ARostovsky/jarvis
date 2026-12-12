import { ARBITER, agents, selected } from './state.js';
import { WS } from './tabs.js';
import { kidsOf, layout } from './graph.js';
import { loadJson, saveJson } from './util/dom.js';
import { parentOf } from './views.js';
import { select } from './select.js';

// A lead folds its sub-agents into a +N badge while none of them is working, and unfolds when one gets a task.
// Clicking the badge overrides that (remembered per workspace) until auto agrees with it again.
export const active = (a) => ['running', 'waiting'].includes(a.agent.status);
const overrides = {};
export const override = () => overrides[WS] ??= (() => {
  const v = loadJson(`jarvis.collapsed.${WS}`);
  return Array.isArray(v) ? Object.fromEntries(v.map((id) => [id, true])) : v; // older format: list of folded ids
})();
// Jarvis folds differently: it hides only groups that have been idle for a while, and does so on its own once it has more than 8 agents.
const JARVIS_FOLD_AT = 8, IDLE_HIDE_MS = 10 * 60 * 1000;
const fresh = (a) => active(a) || Date.now() - (a.since ?? 0) < IDLE_HIDE_MS;
export const busyTree = (a) => fresh(a) || kidsOf(a.agent.id).some(fresh);
// Idle time passes without events, so check now and then whether a group should go.
setInterval(() => { if (isFolded(ARBITER) && kidsOf(ARBITER).some((a) => !a.hidden && !busyTree(a) && a.agent.id !== selected && a.agent.id !== parentOf(selected))) layout(); }, 30000);
export const autoFold = (id) => (id === ARBITER ? kidsOf(ARBITER).length > JARVIS_FOLD_AT : !kidsOf(id).some(active));
export const isFolded = (id) => override()[id] ?? autoFold(id);
export const saveOverride = () => saveJson(`jarvis.collapsed.${WS}`, override());
// Single agents of Jarvis can be hidden by hand; one comes back when it, or one of its sub-agents, turns busy after the hide time (by the event's `at`, so replayed history from before the hide never unhides).
const hiddenSets = {};
// Entries from before hide times were stored are `true`: they count as hidden now, so replayed history stays older and live work still unhides.
export const hiddenByHand = () => hiddenSets[WS] ??= Object.fromEntries(Object.entries(loadJson(`jarvis.hidden.${WS}`)).map(([id, v]) => [id, v === true ? Date.now() : v]));
export function hideAgent(id, on) {
  if (on) hiddenByHand()[id] = Date.now(); else delete hiddenByHand()[id];
  saveJson(`jarvis.hidden.${WS}`, hiddenByHand());
  layout();
  leaveHidden();
}
// After the user hides the agent whose chat is open, fall back to Jarvis's chat. Automatic folding never hides the selected agent.
const leaveHidden = () => { if (selected && agents.get(selected)?.hidden) select(ARBITER); };
// Jarvis's badge: with anything hidden it shows everything, otherwise it hides the idle agents.
export const anyHidden = () => kidsOf(ARBITER).some((a) => a.hidden);
export const idleShown = () => kidsOf(ARBITER).filter((a) => !a.hidden && !active(a) && !kidsOf(a.agent.id).some(active));
export const toggleJarvis = () => (anyHidden() ? showAll() : hideIdle());
export function showAll() {
  hiddenSets[WS] = {};
  saveJson(`jarvis.hidden.${WS}`, {});
  override()[ARBITER] = false; // until the user hides idle agents again
  saveOverride();
  layout();
}
// Hides every group idle right now, the selected one too, and hands hiding back to auto.
export function hideIdle() {
  for (const a of idleShown()) hiddenByHand()[a.agent.id] = Date.now();
  saveJson(`jarvis.hidden.${WS}`, hiddenByHand());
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
