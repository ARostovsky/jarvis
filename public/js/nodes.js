import { $, el, loadJson, saveJson, short } from './util/dom.js';
import { ARBITER, agents, arbiterModel, pos, selected, settingsModel } from './state.js';
import { WS } from './tabs.js';
import { active, autoFold, hiddenByHand, hideAgent, isFolded, override, saveOverride, toggleCollapse } from './fold.js';
import { deleteAgentUi, pickEffort, pickModel } from './sidebar.js';
import { draggable } from './viewport.js';
import { kidsOf, layout } from './graph.js';
import { menu } from './menu.js';
import { post } from './api.js';
import { renderVia } from './connections.js';
import { replaying } from './events.js';
import { select } from './select.js';

// Positions of dragged nodes survive page reloads.
export const posKey = () => `jarvis.positions.${WS}`;
const savedPos = () => loadJson(posKey());
export const savePos = (id, p) => saveJson(posKey(), { ...savedPos(), [id]: p });

export function addAgent(agent, at = Date.now()) {
  if (agents.has(agent.id)) return Object.assign(agents.get(agent.id).agent, agent);
  if (agent.id === ARBITER) {
    agents.set(ARBITER, { agent, g: $('core'), log: [], loaded: true });
    return setStatus(ARBITER, agent.status, at);
  }
  const fold = replaying ? ' folded' : ''; // unplaced until `ready` lays them out
  const link = el('line', { class: 'link' + fold, x1: 0, y1: 0, x2: 0, y2: 0 }, $('links'));
  const g = el('g', { class: 'node' + fold, role: 'button', tabindex: 0 }, $('nodes'));
  el('circle', { class: 'halo', r: 50 }, g);
  el('circle', { class: 'ring', r: 38 }, g);
  el('text', { y: 5 }, g).textContent = short(agent.name, 12);
  const sub = el('text', { class: 'sub', y: 72 }, g); // labels start below the selection reticle (r 58)
  const act = el('text', { class: 'act', y: 88 }, g);
  const badge = el('g', { class: 'badge folded' }, g);
  el('circle', { cx: 36, cy: -36, r: 12 }, badge);
  el('text', { x: 36, y: -32 }, badge);
  badge.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); toggleCollapse(agent.id); });
  draggable(g, agent.id);
  g.oncontextmenu = (ev) => menu(ev, [
    ['Open log', () => select(agent.id)],
    ['Model…', () => pickModel(agent.id)],
    ['Effort…', () => pickEffort(agent.id)],
    ...(kidsOf(agent.id).length ? [[isFolded(agent.id) ? 'Expand sub-agents' : 'Collapse sub-agents', () => toggleCollapse(agent.id)]] : []),
    ...((agent.parentId ?? ARBITER) === ARBITER ? [['Hide', () => hideAgent(agent.id, true)]] : []),
    ...(agent.parentId && agent.parentId !== ARBITER ? [['Collapse with siblings', () => toggleCollapse(agent.parentId)]] : []), // a visible sub-agent means its lead is unfolded
    ...(stoppable(agent.id) ? [['Stop', () => post('/stop', { id: agent.id })]] : []),
    ['Delete agent…', () => deleteAgentUi(agent.id), true],
  ]);
  g.onkeydown = (e) => { if (e.key === 'Enter') select(agent.id); };
  const p = savedPos()[agent.id];
  agents.set(agent.id, { agent, g, link, sub, act, badge, log: [], loaded: !replaying, p, pinned: !!p });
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
    // Replayed history must not drop overrides or unhide: its stretches are old, and the snapshot is replayed on every workspace switch.
    if (!replaying && lead !== ARBITER && override()[lead] === autoFold(lead)) { delete override()[lead]; saveOverride(); }
    const top = lead === ARBITER ? id : lead;
    if (active(a) && at > hiddenByHand()[top]) { delete hiddenByHand()[top]; saveJson(`jarvis.hidden.${WS}`, hiddenByHand()); }
    layout(); // may fold or unfold its lead, or show it among Jarvis's busy agents
  }
  a.g.classList.remove('running', 'idle', 'waiting', 'error', 'stopped');
  a.g.classList.add(status);
  if (a.sub) a.sub.textContent = [status, a.agent.model, a.agent.effort, ctxPct(a.agent) && `${ctxPct(a.agent)}%`].filter(Boolean).join(' · ');
  if (a.link) a.link.style.stroke = status === 'running' ? 'var(--cyan)' : '';
  a.link?.classList.toggle('stopped', status === 'stopped');
  if (id === selected) syncStop();
}

// STOP only means something while an agent is working or waiting for you.
const stoppable = (id) => ['running', 'waiting'].includes(agents.get(id)?.agent.status);
export const syncStop = () => {
  $('pstop').hidden = !stoppable(selected);
  $('pcompact').hidden = stoppable(selected) || !agents.get(selected)?.agent.sessionId; // compact needs an idle session with history
  $('preset').hidden = selected !== ARBITER || $('pcompact').hidden;
};
// Share of the context window used after the last turn; 0 until the first measurement.
const ctxPct = (ag) => ag.context ? Math.round(100 * ag.context.tokens / ag.context.max) : 0;
export const kTok = (n) => `${Math.round(n / 1000)}k`;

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
// What model an agent really runs: what its session reported, else what was asked for, else the settings default.
const modelLabel = (ag) => ag.runtimeModel ?? ag.model ?? (ag.id === ARBITER ? arbiterModel : settingsModel) ?? '';
// Cost of an agent plus everything it spawned, recursively.
const subtreeCost = (id) => (agents.get(id)?.agent.costUsd ?? 0) + kidsOf(id).reduce((s, c) => s + subtreeCost(c.agent.id), 0);
export function renderTitle() {
  const a = agents.get(selected);
  if (!a) return;
  const name = selected === ARBITER ? 'JARVIS' : `${a.agent.name.toUpperCase()} · ${selected}`;
  const cfg = [modelLabel(a.agent), a.agent.effort ?? 'medium'].filter(Boolean).join(' · ');
  const own = a.agent.costUsd ?? 0, total = subtreeCost(selected);
  $('ptitle').textContent = name;
  const sp = $('stepprompt'); // a pipeline step agent's static system prompt, shown collapsed
  sp.hidden = !a.agent.stepPrompt;
  sp.querySelector('pre').textContent = a.agent.stepPrompt ?? '';
  renderVia();
  $('ptitle').title = `${cfg}\n$${own.toFixed(3)} own${total > own ? `, $${total.toFixed(3)} with sub-agents` : ''}`;
  const ctx = a.agent.context;
  const item = (text, cls = '', title = '') => Object.assign(document.createElement('span'), { textContent: text, className: cls, title });
  const cost = item(`$${own.toFixed(2)}`);
  if (selected === ARBITER && wsCost.ceiling > 0) { // the workspace total (what the ceiling counts) with the ceiling, coloured like the tab badge; the same number is not shown twice when Jarvis is the only spender
    const { usd, ceiling } = wsCost, pct = Math.floor(usd / ceiling * 100);
    cost.append(' ', item(usd > own + 0.0005 ? `(Σ $${usd.toFixed(2)} / $${ceiling})` : `/ $${ceiling}`, pct >= 100 ? 'full' : pct >= 80 ? 'warn' : '', 'Workspace total of all agents / cost ceiling'));
  } else if (total > own + 0.0005) cost.append(' ', item(`(Σ $${total.toFixed(2)})`));
  // Items are never broken inside; a long line wraps between them, the dot stays with the item before it.
  const parts = [modelLabel(a.agent), a.agent.effort ?? 'medium'].filter(Boolean).map((t) => item(t)).concat(cost, ctx ? item(`ctx ${kTok(ctx.tokens)}/${kTok(ctx.max)} (${ctxPct(a.agent)}%)`) : []);
  $('pmeta').replaceChildren(...parts.flatMap((p, i) => (i ? ['\u00a0· ', p] : [p])));
  $('pmeta').classList.toggle('full', ctxPct(a.agent) >= 80);
}
export const wsCost = { usd: 0, ceiling: 0 };
