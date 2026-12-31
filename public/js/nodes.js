import { post } from './api.js';
import { active, autoFold, grayLabel, grayOf, hiddenByHand, isFolded, override, saveOverride } from './fold.js';
import { badgeClick, hideAgent, revealGray, toggleCollapse, toggleGray } from './foldops.js';
import { layout } from './graph.js';
import { draggable } from './mapinput.js';
import { menu } from './menu.js';
import { select } from './select.js';
import { deleteAgentUi, pickEffort, pickModel } from './sidebar.js';
import { agents, ARBITER, kidsOf, pos, replaying, selected, WS } from './state.js';
import { connOfAgent, modelLabelOf } from './squads.js';
import { $, el, saveJson, short } from './util/dom.js';
import { copyText } from './util/toast.js';
import { savedPos } from './viewport.js';
import { ctxPct, modelLabel, stoppable, syncStop } from './title.js';

export function addAgent(agent, at = Date.now()) {
  if (agents.has(agent.id)) return Object.assign(agents.get(agent.id).agent, agent);
  if (agent.id === ARBITER) {
    agents.set(ARBITER, { agent, g: $('core'), log: [], durs: new Map(), loaded: !replaying }); // the chat log is fetched like any agent's: the snapshot carries state, not lines
    return setStatus(ARBITER, agent.status, at);
  }
  const fold = replaying ? ' folded' : ''; // unplaced until `ready` lays them out
  const link = el('line', { class: 'link' + fold, x1: 0, y1: 0, x2: 0, y2: 0 }, $('links'));
  const g = el('g', { class: 'node' + fold, role: 'button', tabindex: 0 }, $('nodes'));
  el('circle', { class: 'halo', r: 50 }, g);
  el('circle', { class: 'ring', r: 38 }, g);
  el('circle', { class: 'breath', r: 38 }, g); // the running-state stroke-4 twin of the ring, opacity-animated by the compositor (graph.css)
  const name = el('text', { y: 5 }, g);
  name.textContent = short(agent.name, 12);
  const sub = el('text', { class: 'sub', y: 72 }, g); // line 1, the model line: model · effort · context %; labels start below the selection reticle (r 58)
  const st = el('text', { class: 'st', y: 88 }, g); // line 2, the status word alone, in the state's ink (Q40-A)
  const act = el('text', { class: 'act', y: 104 }, g); // the peek tail (Q41-D): fades in on stream or tool activity, fades out by itself
  const badge = el('g', { class: 'badge folded' }, g);
  el('circle', { cx: 36, cy: -36, r: 15 }, badge);
  el('text', { x: 36, y: -30 }, badge);
  el('line', { class: 'dash folded', x1: 27, x2: 45, y1: -36, y2: -36 }, badge); // the collapse dash: a deliberate minus, not a thin text glyph
  badge.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); badgeClick(agent.id); }); // a folded fan expands, an open minus folds, the open count reveals its hidden fresh moons
  const gray = el('g', { class: 'badge gray folded' }, g); // the pool's rim control: parked +N closed, the minus open (graph.js places it)
  el('circle', { r: 15 }, gray);
  el('text', { y: 6 }, gray);
  el('line', { class: 'dash folded' }, gray);
  gray.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); toggleGray(agent.id); });
  const more = el('g', { class: 'badge gray more folded' }, g); // the arc-end remainder of an open pool, +N with what is still hidden
  el('circle', { r: 15 }, more);
  el('text', { y: 6 }, more);
  more.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); revealGray(agent.id); });
  draggable(g, agent.id);
  // The fold block, separated like the arbiter's visibility block (sidebar.js): Hide belongs here for every
  // agent, a lead's moons included (layout folds a hand-hidden moon into its lead's badge). Built per open:
  // the kids and the fold state change while the node lives.
  const vis = () => [
    ...(kidsOf(agent.id).length ? [[isFolded(agent.id) ? 'Expand sub-agents' : 'Collapse sub-agents', () => toggleCollapse(agent.id)]] : []),
    ['Hide', () => hideAgent(agent.id, true)],
    ...(agent.parentId && agent.parentId !== ARBITER ? [['Collapse with siblings', () => toggleCollapse(agent.parentId)]] : []), // a visible sub-agent means its lead is unfolded
  ];
  // The same row style the arbiter's moon menu holds (sidebar.js): the id and the current model/effort as
  // the grey right-aligned values, the picker chevron at the right edge; the plain click already opens
  // the log, so no Open log item.
  g.oncontextmenu = (ev) => menu(ev, [
    ['Copy hash id', () => copyText(agent.id), false, agent.id, '', false, agent.id],
    ['Model', () => pickModel(agent.id), false, '', '', false, modelLabel(agent), true],
    ['Effort', () => pickEffort(agent.id), false, '', '', false, agent.effort ?? 'medium', true],
    '-', ...vis(), '-',
    ...(stoppable(agent.id) ? [['Stop', () => post('/api/stop', { id: agent.id })]] : []),
    ['Delete agent…', () => deleteAgentUi(agent.id), true, '', '', true], // asks twice: the menu item arms in place
  ]);
  g.onkeydown = (e) => { if (e.key === 'Enter') select(agent.id); };
  const p = savedPos()[agent.id];
  agents.set(agent.id, { agent, g, link, sub, st, act, badge, gray, more, name, log: [], durs: new Map(), loaded: !replaying, p, pinned: !!p });
  if (agent.parentId && agent.parentId !== ARBITER) link.classList.add('sublink');
  setStatus(agent.id, agent.status, at);
  layout();
}

export function removeAgent(id) {
  const a = agents.get(id);
  if (!a || id === ARBITER) return;
  a.g.remove();
  a.link.remove();
  agents.delete(id);
  if (selected === id) $('pclose').onclick();
  layout();
}

export function setStatus(id, status, at = Date.now()) {
  const a = agents.get(id);
  if (!a) return;
  const was = active(a);
  a.agent.status = status;
  if (was !== active(a) || a.since === undefined) a.since = at; // start of the current busy or idle stretch
  const lead = a.agent.parentId;
  if (was !== active(a) && lead) {
    // Replayed or backfilled history must not drop overrides or unhide: an old `at` never passes the hide time (a switch lifts hides through busyAt at `ready` instead, events.js).
    if (!replaying && lead !== ARBITER && override()[lead] === autoFold(lead)) { delete override()[lead]; saveOverride(); }
    if (active(a)) {
      const hand = hiddenByHand();
      for (const k of lead === ARBITER ? [id] : [id, lead]) { // its own hide and its lead group's hide both lift
        if (hand[k] !== undefined && at > hand[k]) { delete hand[k]; saveJson(`jarvis.hidden.${WS}`, hand); }
      }
    }
    layout(); // may fold or unfold its lead, or show it among Jarvis's busy agents
  }
  a.g.classList.remove('running', 'idle', 'waiting', 'parked', 'error', 'stopped');
  a.g.classList.add(status);
  if (a.sub) {
    // The model shows its display label; the raw id line rides a <title> tooltip on the node (never inside
    // the text element: its textContent stays what the line shows, so text assertions see the label only).
    const raw = [status, a.agent.model, a.agent.effort, ctxPct(a.agent) && `${ctxPct(a.agent)}%`].filter(Boolean).join(' · ');
    // Line 1 is today's caption minus the status word (Q40-A); a gray-pool agent trades it for its age, the
    // tooltip keeps the full line either way.
    a.sub.textContent = grayOf(a) ? grayLabel(a) : [a.agent.model ? modelLabelOf(connOfAgent(id, a.agent), a.agent.model) : '', a.agent.effort, ctxPct(a.agent) && `${ctxPct(a.agent)}%`].filter(Boolean).join(' · ');
    (a.tip ??= el('title', {}, a.g)).textContent = raw;
  }
  if (a.st) a.st.textContent = status;
  if (status !== 'running') { clearTimeout(a.peekT); a.act?.classList.remove('peek'); } // only a running moon ever shows a tail (Q41-D)
  if (a.link) a.link.style.stroke = status === 'running' ? 'var(--cyan)' : '';
  a.link?.classList.toggle('stopped', status === 'stopped');
  if (id === selected) syncStop();
}

export function pulse(from, to, cls = '') {
  const shown = (id) => (agents.get(id)?.hidden ? shown(agents.get(id).agent.parentId ?? ARBITER) : id); // a folded agent pulses from the nearest shown ancestor
  const a = pos(shown(from)), b = pos(shown(to));
  const dot = el('circle', { class: `pulse ${cls}`, r: 5 }, $('pulses'));
  const t0 = performance.now(), dur = 900;
  (function step(now) {
    const t = Math.min((now - t0) / dur, 1), e = t * t * (3 - 2 * t);
    dot.setAttribute('cx', a.x + (b.x - a.x) * e);
    dot.setAttribute('cy', a.y + (b.y - a.y) * e);
    dot.setAttribute('r', 5 + Math.sin(t * Math.PI) * 3);
    t < 1 ? requestAnimationFrame(step) : dot.remove();
  })(t0);
}
export const dropAgents = () => { agents.forEach((a, id) => { if (id !== ARBITER) { a.g.remove(); a.link.remove(); } }); agents.clear(); };
