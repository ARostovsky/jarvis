import { removeAsk, showAsk } from './ask.js';
import { autoFold, hiddenByHand, override, saveHidden, saveOverride } from './fold.js';
import { layout } from './graph.js';
import { removeMemoryProposal, showMemoryProposal } from './memory-promotes.js';
import { metricCollectorsSoon, showCollProposal } from './metric-collectors.js';
import { runnerPanelSoon, runnerSrcSoon, showProposal } from './runners.js';
import { appendLog, logEvent, showLog, toolDone } from './log.js';
import { atBottom } from './markdown.js';
import { addAgent, pulse, removeAgent, setStatus } from './nodes.js';
import { schedulePanels } from './panels/body.js';
import { cpop, cpopClose } from './panels/columns.js';
import { jobRows } from './panels/jobrows.js';
import { select } from './select.js';
import { agents, ARBITER, kidsOf, runnerSrcList, panelMap, panelStatus, replaying, selected, setDebugLogs, setReplaying } from './state.js';
import { renderTitle, syncStop } from './title.js';
import { $, short } from './util/dom.js';

function speak(a) {
  a.g.classList.add('speaking');
  clearTimeout(a.speakT);
  a.speakT = setTimeout(() => a.g.classList.remove('speaking'), 120);
}
function endLive(id) {
  const a = agents.get(id);
  if (a) a.live = '';
  if (selected === id) $('log').querySelector('.live')?.remove();
}
// The auto-peek (Q41-D): stream or tool activity fades the act tail in under the status word, and it fades
// out by itself ~4 s after the last update, so a moon gone quiet returns to its two-line rest on its own.
function peek(a) {
  a.act.classList.add('peek');
  clearTimeout(a.peekT);
  a.peekT = setTimeout(() => a.act.classList.remove('peek'), 4000);
}

export const handlers = {
  ready: () => {
    setReplaying(false);
    // The batch carries state, not the transitions, so apply their rules to what survived: drop the
    // overrides that now agree with auto, and lift each hand hide older than a busy turn that already
    // happened, the agent's own or one of its moons' (the live rule of setStatus, read off busyAt).
    const o = override();
    for (const id in o) if (id !== ARBITER && o[id] === autoFold(id)) delete o[id];
    saveOverride();
    const hand = hiddenByHand();
    const busy = (id) => agents.get(id)?.agent.busyAt ?? 0;
    for (const k in hand) if (Math.max(busy(k), ...kidsOf(k).map((m) => busy(m.agent.id))) > hand[k]) delete hand[k];
    saveHidden();
    layout();
    if (!selected) select(ARBITER);
    else if (agents.has(selected)) { renderTitle(); syncStop(); showLog(selected); $('log').scrollTop = $('log').scrollHeight; } // after a reconnect: the entries are new
    else $('pclose').onclick(); // the open agent was removed while the link was down
  },
  // The state batch (the whole snapshot in one event, no log replay): the agents with their current state, the
  // current panels, the pending proposals and asks. The chat comes from the log fetch at `ready`, not from here.
  state: (e) => {
    setDebugLogs(!!e.debug);
    for (const a of e.agents) addAgent(a, a.since);
    for (const [id, name] of Object.entries(e.tools ?? {})) { const a = agents.get(id); if (a?.act) a.act.textContent = short(name.replace(/^mcp__\w+?__/, ''), 18); }
    for (const p of e.panels ?? []) handlers[p.type]?.(p); // panel and panel_status events: each through its own handler, a status must not clobber the panel
    for (const p of e.proposals ?? []) handlers[p.type]?.(p);
    for (const ask of e.asks ?? []) showAsk(ask);
  },
  delta: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.live = (a.live ?? '') + e.text;
    speak(a);
    if (a.act) { a.act.textContent = '…' + a.live.replace(/\s+/g, ' ').slice(-22); peek(a); }
    if (selected === e.agentId) {
      const box = $('log');
      const stick = atBottom(box); // follow the stream only if the user hasn't scrolled up
      let live = box.querySelector('.live');
      if (!live) { appendLog('live', ''); live = box.querySelector('.live'); }
      live.textContent = a.live;
      if (stick) box.scrollTop = box.scrollHeight;
    }
  },
  spawned: (e) => addAgent(e.agent, e.at ?? 0),
  removed: (e) => removeAgent(e.agentId),
  status: (e) => setStatus(e.agentId, e.status, e.at ?? 0), // events from before `at` existed count as long ago
  text: (e) => { endLive(e.agentId); logEvent(e); },
  tool: (e) => {
    endLive(e.agentId);
    logEvent(e);
    const a = agents.get(e.agentId);
    if (a?.act) { a.act.textContent = short(e.name.replace(/^mcp__\w+?__/, ''), 18); if (!replaying) peek(a); } // a replayed history peeks for nothing: rest is two lines
  },
  tool_done: (e) => toolDone(e),
  routed: (e) => {
    if (!replaying && agents.has(e.from)) pulse(e.from, e.to); // from another workspace there is no node to pulse from
    // Messages from the user or from the agent's own parent are its inputs; from anyone else, reports.
    logEvent(e);
  },
  board: (e) => {
    const to = e.to.includes('all') ? [...agents.keys()].filter((id) => id !== e.from) : e.to;
    if (!replaying) to.forEach((id) => pulse(e.from, id, 'note'));
    logEvent(e);
  },
  intercom: (e) => logEvent(e),
  result: (e) => {
    const a = agents.get(e.agentId);
    if (a) a.agent.costUsd = e.costUsd;
    logEvent(e);
    renderTitle();
  },
  runtime: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.agent.runtimeModel = e.model;
    renderTitle();
  },
  config: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    if (e.model !== a.agent.model) a.agent.runtimeModel = undefined;
    Object.assign(a.agent, { model: e.model, effort: e.effort });
    setStatus(e.agentId, a.agent.status);
    renderTitle();
  },
  session: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.agent.sessionId = e.sessionId;
    if (e.agentId === selected) syncStop();
  },
  context: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    // Old log lines lack window/cap/soft: the session window stands in, the bounds fall back to their defaults
    // (the cap clamped to 60% of it, like a fresh measurement without an entry, the soft half).
    a.agent.context = { tokens: e.tokens, max: e.max, window: e.window ?? e.max, cap: e.cap ?? Math.round(0.6 * e.max), soft: e.soft ?? Math.round(e.max / 2) };
    setStatus(e.agentId, a.agent.status);
    renderTitle();
  },
  compacted: (e) => logEvent(e),
  ask: showAsk,
  answered: (e) => removeAsk(e.reqId),
};
Object.assign(handlers, {
  panel: (e) => { if (!replaying && (jobRows(e.data).some((r) => r.stale) || runnerSrcList.some((p) => p.status === 'changed'))) runnerSrcSoon(); if (e.kind === 'jobs') runnerPanelSoon(); const old = panelMap.get(e.panelId); panelMap.set(e.panelId, { panel: { panelId: e.panelId, kind: e.kind, title: e.title, data: e.data, badge: e.badge }, el: old?.el, head: old?.head, body: old?.body, grip: old?.grip, sig: '' }); if (e.kind === 'jobs') for (const q of panelMap.values()) if (q.panel.kind === 'pipeline') q.sig = ''; schedulePanels(); }, // a pipeline's lines show the runs of the jobs panel
  panel_removed: (e) => { if (cpop.id === e.panelId) cpopClose(false); panelMap.get(e.panelId)?.el?.remove(); panelMap.delete(e.panelId); schedulePanels(); },
  panel_status: (e) => { if (!replaying && Array.isArray(e.detail) && e.detail.some((d) => d?.ok === false)) runnerSrcSoon(); panelStatus.set(e.panelId, e); schedulePanels(); },
  runner_source_proposed: (e) => { showProposal(e); runnerSrcSoon(); },
  runner_source_decided: (e) => { document.querySelector(`[data-runner-source="${CSS.escape(e.name)}"]${e.hash ? `[data-hash="${CSS.escape(e.hash)}"]` : ''}`)?.remove(); runnerSrcSoon(); },
  metric_collector_proposed: (e) => { showCollProposal(e); metricCollectorsSoon(); },
  metric_collector_decided: (e) => { document.querySelector(`[data-metric-collector="${CSS.escape(e.name)}"]${e.hash ? `[data-hash="${CSS.escape(e.hash)}"]` : ''}`)?.remove(); metricCollectorsSoon(); },
  memory_promote_proposed: (e) => { showMemoryProposal(e); },
  memory_promote_decided: (e) => { removeMemoryProposal(e); },
});
const ready = handlers.ready;
handlers.ready = () => { ready(); schedulePanels(); };
