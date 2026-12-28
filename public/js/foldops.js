import { active, autoFold, grayClicks, grayN, grayOf, hiddenByHand, hiddenFreshTops, idleShown, isFolded, override, saveHidden, saveOverride } from './fold.js';
import { grayDirty, layout } from './graph.js';
import { select } from './select.js';
import { agents, ARBITER, kidsOf, selected } from './state.js';
// Actions on the fold state: each one lays the map out again.
// Idle time passes without events, so check now and then whether a group should go, or a visible
// agent crossed the 10-minute line into or out of the gray pool. The pass can hide a node too (a
// fresh moon crossing the line with its pool closed), so it owes the same chat fallback as every
// explicit fold op.
setInterval(() => { if (grayDirty()) { layout(); leaveHidden(); } }, 30000);
// A gray agent's hide is its pool's own state, the gray side's only hide verb: the menu closes its
// parent's pool, never a hand entry, so no gray agent can ever sit outside every count.
export function hideAgent(id, on) {
  const a = agents.get(id);
  if (on && a && grayOf(a)) grayClicks()[a.agent.parentId ?? ARBITER] = 0;
  else if (on) hiddenByHand()[id] = Date.now();
  else delete hiddenByHand()[id];
  saveHidden();
  layout();
  leaveHidden();
}
// After the user hides the agent whose chat is open, fall back to Jarvis's chat. Automatic folding never hides the selected agent.
const leaveHidden = () => { if (selected && agents.get(selected)?.hidden) select(ARBITER); };
// The core's cyan badge reads its own population, the fresh tops: with one hidden its plus reveals
// exactly the hidden tops, never the fresh moons a lead's own badge counts or the gray side's pool,
// and with none its minus hides like the menu. A fresh moon's hand entry can never turn the minus
// into a reveal, and the plus never wipes another counter's set.
export const toggleJarvis = () => (hiddenFreshTops().length ? revealTops() : hideIdle());
export function revealTops() {
  const hand = hiddenByHand();
  for (const a of hiddenFreshTops()) delete hand[a.agent.id];
  saveHidden();
  override()[ARBITER] = false; // until the user hides idle agents again
  saveOverride();
  layout();
}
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
// the fresh ones by hand (idle top groups, the fresh idle moons of the busy leads that stay), the
// gray moons of visible leads behind their lead's own parked handle, and the core's gray pool, the
// whole stopped generation at once.
export function hideIdle() {
  const hand = hiddenByHand();
  for (const a of idleShown()) hand[a.agent.id] = Date.now();
  for (const t of kidsOf(ARBITER)) {
    if (hand[t.agent.id] || t.hidden) continue; // a hidden group, by hand or by auto, takes its moons with it
    grayClicks()[t.agent.id] = 0; // its gray moons fold behind their lead's own parked handle
    for (const m of kidsOf(t.agent.id)) if (!active(m) && !grayOf(m)) hand[m.agent.id] = Date.now();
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
// never cross into it, and neither can a gray click touch the cyan group. The pool owns every gray
// agent, hand entries included (an old build could write them on a gray moon), and its opening click
// clears those entries, so the pool's count is always the whole gray side and every click reveals it.
const unhideGrays = (id) => {
  const hand = hiddenByHand();
  if (!kidsOf(id).some((c) => grayOf(c) && hand[c.agent.id])) return;
  for (const c of kidsOf(id)) if (grayOf(c)) delete hand[c.agent.id];
  saveHidden();
};
export function toggleGray(id) {
  grayClicks()[id] = grayN(id) ? 0 : 1;
  if (grayN(id)) unhideGrays(id);
  layout();
  leaveHidden();
}
export function revealGray(id) {
  grayClicks()[id] = grayN(id) + 1; // one more page of GRAY_CAP; layout clamps at the pool's size
  unhideGrays(id);
  layout();
  leaveHidden();
}
// The fan's cyan badge reads its own glyph: a folded fan expands, an open minus folds, and the open
// hidden count reveals exactly the fresh moons the hand store holds, never the whole fan.
export function badgeClick(id) {
  const hand = hiddenByHand();
  if (!isFolded(id)) {
    const hidden = kidsOf(id).filter((c) => hand[c.agent.id] && !grayOf(c));
    if (hidden.length) {
      for (const c of hidden) delete hand[c.agent.id];
      saveHidden();
      layout();
      leaveHidden();
      return;
    }
  }
  toggleCollapse(id);
}
