import { $ } from './util/dom.js';
import { toast } from './util/toast.js';
import { agents, ARBITER, kidsOf, selected, settingsModel, wsArbModel, wsCost, WS } from './state.js';
import { connOfAgent, rawLabel, renderVia } from './squads.js';
// The open chat's header: title, cost, context and the STOP/COMPACT/RESET buttons.
// STOP only means something while an agent is working (also parked on background work) or waiting for you, but it ends the turn: it asks twice too.
export const stoppable = (id) => ['running', 'waiting', 'parked'].includes(agents.get(id)?.agent.status);
// Fixed button slots, so nothing right of a slot ever shifts: [VIEW][COMPACT or STOP][RESET or DELETE][X].
// A slot whose button does not apply keeps its width through a ghost (visibility, not display), so the X and
// the slot after it hold their x position in every state; the wider member of the pair is the ghost.
const slotBtn = (btn, vis, ghost) => {
  if (!vis && armedAt.has(btn)) disarm(btn); // a state change or a switch cancels the ask
  btn.hidden = !vis && !ghost;
  btn.classList.toggle('ghost', !vis && ghost);
};
export const syncStop = () => {
  const ag = agents.get(selected)?.agent;
  const busy = !!ag && stoppable(selected);
  const idle = !!ag && !busy && !!ag.sessionId; // compact needs an idle session with history
  const reset = selected === ARBITER && idle;
  const del = !!ag && selected !== ARBITER;
  slotBtn($('pcompact'), idle, !busy && !!ag); // slot 2: COMPACT, or STOP, or a ghost of COMPACT
  slotBtn($('pstop'), busy, false);
  slotBtn($('preset'), reset, false); // slot 3: RESET, or DELETE, or a ghost of DELETE
  slotBtn($('pdelete'), del, !reset && !del);
};
// STOP, COMPACT, RESET and DELETE ask twice, like the paused pipelines dialog (its constants): the first
// click fills the button's slot with the state color for ARM_MS, a second click after the double-click
// guard fires, and the timer disarms on its own. A switch or a state change disarms through syncStop.
const ARM_MS = 3000, ARM_GUARD_MS = 300;
const LABEL = { pstop: 'STOP', pcompact: 'COMPACT', preset: 'RESET', pdelete: 'DELETE' };
const armedAt = new Map(); // button -> when it was armed
const disarm = (btn) => { armedAt.delete(btn); btn.classList.remove('armed', 'amber', 'red'); btn.textContent = LABEL[btn.id] ?? btn.textContent; };
// An arm never survives a switch of agent or a closed panel: the click after that must arm again, not fire on
// whoever is selected now.
export const disarmAll = () => { for (const b of [...armedAt.keys()]) disarm(b); };
export const askTwice = (btn, cls, act) => () => {
  if (!armedAt.has(btn)) {
    const at = Date.now();
    armedAt.set(btn, at);
    btn.classList.add('armed', cls);
    btn.textContent = 'Confirm?';
    setTimeout(() => { if (armedAt.get(btn) === at) disarm(btn); }, ARM_MS); // the timestamp: a re-arm after a disarm must not be cut by the old timer
    return;
  }
  if (Date.now() - armedAt.get(btn) < ARM_GUARD_MS) return; // a rapid double click right after arming is one intent
  disarm(btn);
  act();
};
// Share of the context window used after the last turn; 0 until the first measurement.
// The window is the model entry's contextWindow, not what the session reported (wrong for some gateways).
export const ctxPct = (ag) => ag.context ? Math.round(100 * ag.context.tokens / (ag.context.window || ag.context.max)) : 0;
export const kTok = (n) => `${Math.round(n / 1000)}k`;

// What model an agent really runs: what its session reported, else what was asked for, else the settings default.
const modelId = (ag) => ag.runtimeModel ?? ag.model ?? (ag.id === ARBITER ? wsArbModel.get(WS) : settingsModel) ?? '';
// The display label of what the agent runs. A live session reports suffixed runtime ids (claude-opus-5-5[1m],
// ARCHITECTURE.md) that have no exact entry: retry without the [..] marker, then with the configured id,
// before falling back to the raw id (the default everywhere).
export const modelLabel = (ag) => {
  const conn = connOfAgent(ag.id, ag), id = modelId(ag);
  return rawLabel(conn, id) || rawLabel(conn, id.replace(/\[[^\]]*\]$/, '')) || (ag.runtimeModel ? rawLabel(conn, ag.model) : '') || id;
};
// Cost of an agent plus everything it spawned, recursively.
const subtreeCost = (id) => (agents.get(id)?.agent.costUsd ?? 0) + kidsOf(id).reduce((s, c) => s + subtreeCost(c.agent.id), 0);
// The card above the log: uniform collapsible rows of one control (the 12px summary plus the mono pre),
// every row collapsed by default and rebuilt from the agent's own fields at every select; a row whose fact
// is missing hides, and the separator hides with the last row. The prompt row opens the FULL composed
// prompt exactly as the session start sent it (the lazy fetch below), the arbiter's row reads "System
// prompt" (no Step: the arbiter is not a step) and shows for the arbiter alone without a step prompt.
const cardRow = (id, label, text) => {
  const row = $(id);
  row.hidden = !text;
  if (text) {
    row.querySelector('summary').textContent = label;
    row.querySelector('pre').textContent = text;
  }
  return !!text;
};
let cardOf = null;
export function renderCard() {
  const a = agents.get(selected);
  if (!a) return;
  const arb = selected === ARBITER;
  const sp = $('stepprompt');
  if (cardOf !== selected) { cardOf = selected; for (const r of [sp, $('taskrow'), $('cwdrow')]) r.open = false; } // a switch reseals every row: collapsed by default is the card's built state, not a memory of the last agent
  sp.hidden = !(arb || a.agent.stepPrompt);
  if (!sp.hidden) {
    sp.querySelector('summary').textContent = arb ? 'System prompt' : 'Step system prompt';
    sp.querySelector('pre').textContent = a.prompt ?? '';
  }
  const task = cardRow('taskrow', 'Task', a.agent.task);
  const cwd = cardRow('cwdrow', 'Working folder', a.agent.cwd);
  $('cardsep').hidden = sp.hidden && !task && !cwd;
}
// The prompt row's lazy fetch: the first expand of an agent's row fetches the composed prompt once and
// caches it on the agent entry (a re-expand reads the cache, never the route again); a failed fetch leaves
// the row open and empty, so the next expand retries.
$('stepprompt').addEventListener('toggle', () => {
  const row = $('stepprompt');
  if (!row.open) return;
  const id = selected, a = agents.get(id);
  if (!a || a.prompt !== undefined || a.prompting) return;
  a.prompting = true;
  fetch(`/api/agent-prompt?ws=${encodeURIComponent(WS)}&id=${encodeURIComponent(id)}`)
    .then((r) => { if (!r.ok) throw new Error(`prompt ${r.status}`); return r.json(); })
    .then((b) => { a.prompt = b.text ?? ''; if (selected === id) row.querySelector('pre').textContent = a.prompt; })
    .catch(() => { if (selected === id) toast('the system prompt is not reachable'); })
    .finally(() => { a.prompting = false; });
});
export function renderTitle() {
  const a = agents.get(selected);
  if (!a) return;
  const name = selected === ARBITER ? 'JARVIS' : a.agent.name.toUpperCase() || selected; // the id stays in the tooltip: two agents can share a name; a spawn with no name falls back to it
  const cfg = [modelId(a.agent), a.agent.effort ?? 'medium'].filter(Boolean).join(' · ');
  const own = a.agent.costUsd ?? 0, total = subtreeCost(selected);
  $('ptitle').textContent = name;
  renderCard();
  renderVia();
  $('ptitle').title = `${selected === ARBITER ? '' : `${selected}\n`}${cfg}\n$${own.toFixed(3)} own${total > own ? `, $${total.toFixed(3)} with sub-agents` : ''}`;
  const ctx = a.agent.context;
  const item = (text, cls = '', title = '') => Object.assign(document.createElement('span'), { textContent: text, className: cls, title });
  const cost = item(`$${own.toFixed(2)}`);

  if (selected === ARBITER && wsCost.ceiling > 0) { // the workspace total (what the ceiling counts) with the ceiling, coloured like the tab badge; the same number is not shown twice when Jarvis is the only spender
    const { usd, ceiling } = wsCost, pct = Math.floor(usd / ceiling * 100);
    cost.append(' ', item(usd > own + 0.0005 ? `(Σ $${usd.toFixed(2)} / $${ceiling})` : `/ $${ceiling}`, pct >= 100 ? 'full' : pct >= 80 ? 'warn' : '', 'Workspace total of all agents / cost ceiling'));
  } else if (total > own + 0.0005) cost.append(' ', item(`(Σ $${total.toFixed(2)})`));
  // Inline with the title, one line, never two: the name and the metadata differ by style, so no
  // separator glyph leads the metadata; the parts are joined by ' · ' into one whole line that
  // ellipsizes as one (CSS on #pmeta) when the panel is narrow, and the full text stays in the
  // tooltip. The model shows its display label; a custom label carries the raw id in its own tooltip
  // and in the row's tooltip.
  const mid = modelId(a.agent), mlab = modelLabel(a.agent);
  // The context figure: current / cap / window, the percent of the window. Muted normally, amber over the
  // soft bound, red over the hard cap. It is the line's last part and gives up its room with the rest of
  // the metadata: nothing in the line is protected, the line ellipsizes as a whole.
  const fig = ctx ? item(`ctx ${kTok(ctx.tokens)}/${kTok(ctx.cap)}/${kTok(ctx.window)} (${ctxPct(a.agent)}%)`) : null;
  const leadParts = [mlab && item(mlab, '', mlab !== mid ? mid : ''), item(a.agent.effort ?? 'medium')].filter(Boolean).concat(cost);
  const parts = leadParts.concat(fig ?? []);
  const meta = $('pmeta');
  meta.replaceChildren(...parts.flatMap((p, i) => (i ? [' · ', p] : [p])));
  const texts = parts.map((p) => p.textContent);
  if (mlab && mlab !== mid) texts[0] = mid; // the row tooltip keeps the raw id the label replaces
  meta.title = texts.join(' · ');
  const over = !!ctx && ctx.tokens > ctx.cap;
  meta.classList.toggle('over', over);
  meta.classList.toggle('full', !!ctx && !over && ctx.soft > 0 && ctx.tokens > ctx.soft);
}
