import { agents, ARBITER, kidsOf, parentOf, selected, WS } from './state.js';
import { loadJson, saveJson } from './util/dom.js';

// A lead folds its sub-agents into a +N badge while none of them is working, and unfolds when one gets a task.
// Clicking the badge overrides that (remembered per workspace) until auto agrees with it again.
export const active = (a) => ['running', 'waiting', 'parked'].includes(a.agent.status);
const overrides = {};
export const override = () => overrides[WS] ??= (() => {
  const v = loadJson(`jarvis.collapsed.${WS}`);
  return Array.isArray(v) ? Object.fromEntries(v.map((id) => [id, true])) : v; // older format: list of folded ids
})();
// Jarvis folds differently: it hides only groups that have been idle for a while, and does so on its own once it has more than 8 agents.
const JARVIS_FOLD_AT = 8, IDLE_HIDE_MS = 10 * 60 * 1000;
const fresh = (a) => active(a) || Date.now() - (a.since ?? 0) < IDLE_HIDE_MS;
export const busyTree = (a) => fresh(a) || kidsOf(a.agent.id).some(fresh);
export const autoFold = (id) => (id === ARBITER ? kidsOf(ARBITER).length > JARVIS_FOLD_AT : !kidsOf(id).some(active));
export const isFolded = (id) => override()[id] ?? autoFold(id);
export const saveOverride = () => saveJson(`jarvis.collapsed.${WS}`, override());
// The gray pool of long-stopped agents: nothing in an agent's tree has been fresh for IDLE_HIDE_MS,
// the same clock as Jarvis's auto-hide, so the two can never disagree; idle follows the same rule.
export const grayOf = (a) => !busyTree(a);
// A gray handle is a two-state toggle: grayN 0 is the closed pool (the badge parked with the whole
// count), 1 the open one (the newest GRAY_CAP moons out, the badge a minus that closes it again). A
// lead's fan starts open, the core closed. View state per workspace, never saved (graph.js owns the
// placement and the counts).
const grayArcs = {};
export const grayClicks = () => (grayArcs[WS] ??= {});
export const grayN = (id) => grayClicks()[id] ?? (id === ARBITER ? 0 : 1);
// Reveals page newest-first: `since` is the start of an agent's current idle stretch, the moment it
// last finished, so an open pool shows the most recently stopped agents, never day-old ones first.
export const newestFirst = (arr) => arr.sort((a, b) => (b.since ?? 0) - (a.since ?? 0));
// A gray-pool agent trades the model line of its sub-label for its age: the age is what the pool is about,
// and the status word below carries the state on its own (Q40-A).
const ageShort = (ms) => { const m = Math.max(1, Math.round(ms / 6e4)); return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
export const grayLabel = (a) => ageShort(Date.now() - (a.since ?? 0));
// Single agents of Jarvis can be hidden by hand; one comes back when it, or one of its sub-agents, turns busy after the hide time (by the event's `at`, so replayed history from before the hide never unhides).
const hiddenSets = {};
// Entries from before hide times were stored are `true`: they count as hidden now, so replayed history stays older and live work still unhides.
export const hiddenByHand = () => hiddenSets[WS] ??= Object.fromEntries(Object.entries(loadJson(`jarvis.hidden.${WS}`)).map(([id, v]) => [id, v === true ? Date.now() : v]));
export const saveHidden = () => saveJson(`jarvis.hidden.${WS}`, hiddenByHand());
// Jarvis's badge: with anything fresh hidden it shows everything, otherwise it hides the idle agents,
// fresh and gray together. The fresh group only: a gray agent hidden by hand is the gray side's own
// state, and so is the gray pool; neither counts here.
export const anyHidden = () => Object.keys(hiddenByHand()).some((id) => { const a = agents.get(id); return !!a && !grayOf(a); }) || kidsOf(ARBITER).some((a) => a.hidden && !grayOf(a));
// A fresh top's visibility rule, the ring's own word (graph.js lays the tops out by it): the pool owns
// the grays, a hand entry hides, and Jarvis's fold keeps the busy trees plus the open chat's two
// carve-outs, the selected agent and its parent.
export const topKept = (a) => !grayOf(a) && !hiddenByHand()[a.agent.id] && (!isFolded(ARBITER) || busyTree(a) || a.agent.id === selected || a.agent.id === parentOf(selected));
// The fresh tops hidden from the ring, the core's cyan badge's own population and the exact set its
// plus click reveals (graph.js renders the count from it): a fresh moon's hand entry is its lead's
// own badge's business and a gray top's the pool's, so neither can turn the badge's minus into a
// reveal or promise a click it does not make.
export const hiddenFreshTops = () => kidsOf(ARBITER).filter((a) => !grayOf(a) && !topKept(a));
// Show all agents is offered while anything at all is hidden by hand, a gray entry included: the
// action wipes the whole store, so a hand-hidden gray agent is never locked out of its pool.
export const handHidden = () => Object.keys(hiddenByHand()).some((id) => agents.get(id));
// The fresh idle tops "Hide idle agents" would still take by hand: gray tops belong to the pool (the
// menu closes the pool instead of hand-hiding them) and auto-hidden tops are hidden already.
export const idleShown = () => kidsOf(ARBITER).filter((a) => !hiddenByHand()[a.agent.id] && !grayOf(a) && !a.hidden && !active(a) && !kidsOf(a.agent.id).some(active));
// "Hide idle agents" (the menu item and the core's cyan minus, the same action) also folds the idle
// moons of busy leads, fresh ones by hand and gray ones behind their lead's own pool, and closes an
// open core pool: the item and the minus show while any of those would still take someone. A gray
// moon counts while its pool is open only: a closed pool already holds it, nothing left to take.
export const hideableIdle = () => idleShown().length || grayN(ARBITER) > 0 || kidsOf(ARBITER).some((t) => !hiddenByHand()[t.agent.id] && !t.hidden && kidsOf(t.agent.id).some((m) => !hiddenByHand()[m.agent.id] && !active(m) && (!grayOf(m) || grayN(t.agent.id) > 0)));
