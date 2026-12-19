import { $ } from './util/dom.js';
import { agents, ARBITER, kidsOf, selected, settingsModel, wsArbModel, wsCost, WS } from './state.js';
import { renderVia } from './squads.js';
// The open chat's header: title, cost, context and the STOP/COMPACT/RESET buttons.
// STOP only means something while an agent is working or waiting for you.
export const stoppable = (id) => ['running', 'waiting'].includes(agents.get(id)?.agent.status);
export const syncStop = () => {
  $('pstop').hidden = !stoppable(selected);
  $('pcompact').hidden = stoppable(selected) || !agents.get(selected)?.agent.sessionId; // compact needs an idle session with history
  $('preset').hidden = selected !== ARBITER || $('pcompact').hidden;
};
// Share of the context window used after the last turn; 0 until the first measurement.
export const ctxPct = (ag) => ag.context ? Math.round(100 * ag.context.tokens / ag.context.max) : 0;
export const kTok = (n) => `${Math.round(n / 1000)}k`;

// What model an agent really runs: what its session reported, else what was asked for, else the settings default.
const modelLabel = (ag) => ag.runtimeModel ?? ag.model ?? (ag.id === ARBITER ? wsArbModel.get(WS) : settingsModel) ?? '';
// Cost of an agent plus everything it spawned, recursively.
const subtreeCost = (id) => (agents.get(id)?.agent.costUsd ?? 0) + kidsOf(id).reduce((s, c) => s + subtreeCost(c.agent.id), 0);
export function renderTitle() {
  const a = agents.get(selected);
  if (!a) return;
  const name = selected === ARBITER ? 'JARVIS' : a.agent.name.toUpperCase() || selected; // the id stays in the tooltip: two agents can share a name; a spawn with no name falls back to it
  const cfg = [modelLabel(a.agent), a.agent.effort ?? 'medium'].filter(Boolean).join(' · ');
  const own = a.agent.costUsd ?? 0, total = subtreeCost(selected);
  $('ptitle').textContent = name;
  const sp = $('stepprompt'); // a pipeline step agent's static system prompt, shown collapsed
  sp.hidden = !a.agent.stepPrompt;
  sp.querySelector('pre').textContent = a.agent.stepPrompt ?? '';
  renderVia();
  $('ptitle').title = `${selected === ARBITER ? '' : `${selected}\n`}${cfg}\n$${own.toFixed(3)} own${total > own ? `, $${total.toFixed(3)} with sub-agents` : ''}`;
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
