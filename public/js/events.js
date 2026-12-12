import { $, short } from './util/dom.js';
import { ARBITER, agents, selected } from './state.js';
import { addAgent, pulse, removeAgent, renderTitle, setStatus, syncStop } from './nodes.js';
import { appendLog, logEvent, showLog } from './log.js';
import { atBottom } from './markdown.js';
import { autoFold, override, saveOverride } from './fold.js';
import { cpop, cpopClose } from './panels/columns.js';
import { jobRows, jobSrcList, jobSrcSoon, panelMap, panelStatus } from './panels/jobrows.js';
import { layout } from './graph.js';
import { schedulePanels } from './panels/body.js';
import { select } from './select.js';
import { showAsk } from './ask.js';
import { showProposal } from './jobsources.js';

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

export let replaying = true, curPos = 0; // curPos: the log position of the live event being handled
export const handlers = {
  ready: () => {
    replaying = false;
    // The replay's transitions skipped the override cleanup, so drop the overrides that now agree with auto.
    const o = override();
    for (const id in o) if (id !== ARBITER && o[id] === autoFold(id)) delete o[id];
    saveOverride();
    layout();
    if (!selected) select(ARBITER);
    else if (agents.has(selected)) { renderTitle(); syncStop(); showLog(selected); $('log').scrollTop = $('log').scrollHeight; } // after a reconnect: the entries are new
    else $('pclose').onclick(); // the open agent was removed while the link was down
  },
  delta: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.live = (a.live ?? '') + e.text;
    speak(a);
    if (a.act) a.act.textContent = '…' + a.live.replace(/\s+/g, ' ').slice(-22);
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
    if (!e.slim) logEvent(e); // slim: the snapshot's last tool of an agent whose log is not loaded, just the label
    const a = agents.get(e.agentId);
    if (a?.act) a.act.textContent = short(e.name.replace(/^mcp__\w+?__/, ''), 18);
  },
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
    if (!e.slim) logEvent(e); // slim: the snapshot's last result of an agent whose log is not loaded, just its cost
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
    a.agent.context = { tokens: e.tokens, max: e.max };
    setStatus(e.agentId, a.agent.status);
    renderTitle();
  },
  compacted: (e) => logEvent(e),
  ask: showAsk,
  answered: (e) => document.querySelector(`[data-req="${CSS.escape(e.reqId)}"]`)?.remove(),
};
Object.assign(handlers, {
  panel: (e) => { if (!replaying && (jobRows(e.data).some((r) => r.stale) || jobSrcList.some((p) => p.status === 'changed'))) jobSrcSoon(); const old = panelMap.get(e.panelId); panelMap.set(e.panelId, { panel: { panelId: e.panelId, kind: e.kind, title: e.title, data: e.data, badge: e.badge }, el: old?.el, head: old?.head, body: old?.body, sig: '' }); if (e.kind === 'jobs') for (const q of panelMap.values()) if (q.panel.kind === 'pipeline') q.sig = ''; schedulePanels(); }, // a pipeline's lines show the runs of the jobs panel
  panel_removed: (e) => { if (cpop.id === e.panelId) cpopClose(false); panelMap.get(e.panelId)?.el?.remove(); panelMap.delete(e.panelId); schedulePanels(); },
  panel_status: (e) => { if (!replaying && Array.isArray(e.detail) && e.detail.some((d) => d?.ok === false)) jobSrcSoon(); panelStatus.set(e.panelId, e); schedulePanels(); },
  job_source_proposed: (e) => { showProposal(e); jobSrcSoon(); },
  provider_proposed: (e) => handlers.job_source_proposed(e), // event names of older logs
  provider_decided: (e) => handlers.job_source_decided(e),
  job_source_decided: (e) => { document.querySelector(`[data-job-source="${CSS.escape(e.name)}"]${e.hash ? `[data-hash="${CSS.escape(e.hash)}"]` : ''}`)?.remove(); jobSrcSoon(); },
});
const ready = handlers.ready;
handlers.ready = (e) => { ready(e); schedulePanels(); };
export const setReplaying = (v) => (replaying = v);
export const setCurPos = (v) => (curPos = v);
