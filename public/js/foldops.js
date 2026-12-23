import { active, anyHidden, autoFold, grayClicks, grayN, hiddenByHand, idleShown, isFolded, override, saveHidden, saveOverride } from './fold.js';
import { grayDirty, layout } from './graph.js';
import { select } from './select.js';
import { agents, ARBITER, kidsOf, selected } from './state.js';
// Actions on the fold state: each one lays the map out again.
// Idle time passes without events, so check now and then whether a group should go, or a visible
// agent crossed the 10-minute line into or out of the gray pool.
setInterval(() => { if (grayDirty()) layout(); }, 30000);
export function hideAgent(id, on) {
  if (on) hiddenByHand()[id] = Date.now(); else delete hiddenByHand()[id];
  saveHidden();
  layout();
  leaveHidden();
}
// After the user hides the agent whose chat is open, fall back to Jarvis's chat. Automatic folding never hides the selected agent.
const leaveHidden = () => { if (selected && agents.get(selected)?.hidden) select(ARBITER); };
export const toggleJarvis = () => (anyHidden() ? showAll() : hideIdle());
// Hiding is reversible, never permanent: Show all agents wipes every hand entry, a gray one included,
// so nothing stays locked out of the pools. The pools keep their own open or closed state; only the
// hand-hidden agents come back into the counts.
export function showAll() {
  const hand = hiddenByHand();
  for (const id in hand) delete hand[id];
  saveHidden();
  override()[ARBITER] = false; // until the user hides idle agents again
  saveOverride();
  layout();
}
// Hides idle agents at every level, the cyan minus and the menu's Hide idle agents the same action:
// the fresh ones (idle top groups, the fresh idle moons of the busy leads that stay), the gray moons
// of visible leads, and the core's gray pool behind its parked handle, the whole stopped generation
// at once.
export function hideIdle() {
  const hand = hiddenByHand();
  for (const a of idleShown()) hand[a.agent.id] = Date.now();
  for (const t of kidsOf(ARBITER)) {
    if (hand[t.agent.id] || t.hidden) continue; // a hidden group, by hand or by auto, takes its moons with it
    for (const m of kidsOf(t.agent.id)) if (!active(m)) hand[m.agent.id] = Date.now();
  }
  grayClicks()[ARBITER] = 0; // the whole stopped generation folds behind the parked handle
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
// The gray controls of a pool, by zero rule: the rim badge is the parked +N while nothing is open
// and the minus that closes the pool fully while anything is (graph.js keeps it on the parent's rim);
// the arc-end remainder +N carries what an open pool still hides, a click on it reveals the next
// GRAY_CAP. The state is the pages map alone, so the cyan side (the fold override, hidden by hand) can
// never cross into it, and neither can a gray click touch the cyan group.
export function toggleGray(id) {
  grayClicks()[id] = grayN(id) ? 0 : 1;
  layout();
  leaveHidden();
}
export function revealGray(id) {
  grayClicks()[id] = grayN(id) + 1; // one more page of GRAY_CAP; layout clamps at the pool's size
  layout();
  leaveHidden();
}
