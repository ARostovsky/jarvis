import { $ } from './util/dom.js';
import { ARBITER, agents, setServerInfo, voice, wsConn, wsJobSources, wsLive, wsNames, wsNotes } from './state.js';
import { archiveWs, archiving, notesWs, renameWs, stopAllWs } from './wsops.js';
import { ceilingWs } from './ceiling.js';
import { closeMenu, menu } from './menu.js';
import { connect, wsPost } from './api.js';
import { connectionWs, renderVia } from './connections.js';
import { jobSrcAt, jobSrcList, loadJobSources } from './panels/jobrows.js';
import { openJobSources, pendingProps, renderJobSources } from './jobsources.js';
import { openNewWs } from './newws.js';
import { renderArchived } from './archived.js';
import { renderTitle, wsCost } from './nodes.js';
import { select } from './select.js';
import { setReplaying } from './events.js';
import { setUserView } from './graph.js';

// ---- workspaces (tabs) ----
export let WS = (() => { try { return localStorage.getItem('jarvis.ws'); } catch { return null; } })();
export let es = null;

let tabsSig = '';
let shownWs = null;
let dragId = null;
const clearDrop = () => $('tabs').querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
const dropAfter = (ev, b) => ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2;
export let archivedCount = 0;
export async function refreshTabs() {
  let list, archived;
  try { const b = await (await fetch('/workspaces')).json(); ({ workspaces: list, archived } = b); setServerInfo(b); } catch { return; }
  $('mic').hidden = !voice;
  if (Date.now() - jobSrcAt > 30000) loadJobSources(); // the server hashes every job source folder per call: not on each 2 s poll
  const cur = list.find((w) => w.id === WS);
  if (cur) { wsCost.usd = cur.costUsd ?? 0; wsCost.ceiling = cur.ceiling; renderTitle(); }
  wsNames.clear(); wsJobSources.clear(); wsConn.clear();
  wsNotes.clear(); wsLive.clear();
  list.forEach((w) => (wsNames.set(w.id, w.name), w.jobSources?.length && wsJobSources.set(w.id, w.jobSources), w.connectionId && wsConn.set(w.id, w.connectionId), w.notes && wsNotes.set(w.id, w.notes), w.arbiterLive && wsLive.add(w.id)));
  renderTitle();
  renderVia(); // the label of the open workspace, also at load before the first connections answer
  renderArchived(archived);
  if (!list.length) { // zero workspaces is valid: show the empty screen, no event stream
    if (WS) $('pclose').onclick();
    WS = null;
    renderVia();
    es?.close();
    es = null;
  } else {
    if (!list.some((w) => w.id === WS)) return switchTo(list[0].id);
    if (!es) connect();
  }
  document.body.classList.toggle('empty', !list.length);
  $('emptyArchive').hidden = !archived.length;
  archivedCount = archived.length;
  const pend = pendingProps().length;
  $('gear').title = pend ? `Settings, ${pend} job sources waiting for approval` : 'Settings';
  $('gear').classList.toggle('pending', !!pend);
  // Rebuilding every poll would swallow a click whose mousedown and mouseup straddle the rebuild.
  const sig = JSON.stringify([WS, list, archived.length, jobSrcList.map((p) => [p.name, p.status])]);
  if (sig === tabsSig || dragId) return; // a rebuild mid-drag would drop the dragged tab; ondragend catches up
  tabsSig = sig;
  const keepScroll = $('tabs').scrollLeft; // replaceChildren clamps scrollLeft to 0
  $('tabs').replaceChildren(...list.map((w) => {
    const b = document.createElement('button');
    b.className = w.id === WS ? 'active' : '';
    b.title = `${w.name} · ${w.project ?? 'no project folder'}${w.notes ? ` · notes ${w.notes}` : ''} · $${(w.costUsd ?? 0).toFixed(2)}${w.ceiling > 0 ? ` / $${w.ceiling}` : ', no ceiling'} · right-click for actions`;
    b.append(Object.assign(document.createElement('span'), { className: 'tn', textContent: w.name }));
    const pct = w.ceiling > 0 ? Math.floor((w.costUsd ?? 0) / w.ceiling * 100) : 0;
    if (pct >= 80) b.classList.add('hasc');
    if (pct >= 80) b.append(Object.assign(document.createElement('span'), { className: `tcost ${pct >= 100 ? 'full' : 'warn'}`, textContent: `${pct}%` }));
    if (w.waiting) b.append(Object.assign(document.createElement('span'), { className: 'dot wait', title: `${w.waiting} waiting for you` }));
    else if (w.running) b.append(Object.assign(document.createElement('span'), { className: 'dot run', title: `${w.running} running` }));
    if (w.intercom) b.append(Object.assign(document.createElement('span'), { className: 'mail', textContent: w.intercom, title: `${w.intercom} unread message(s) from other workspaces` }));
    for (const p of w.panels ?? []) if (p.badge?.text) b.append(Object.assign(document.createElement('span'), { className: `pbadge ${p.badge.level}`, textContent: p.badge.text, title: `${p.panelId === 'jobs' ? 'Jobs' : p.panelId}: ${p.badge.text}` }));
    b.onclick = () => switchTo(w.id);
    b.draggable = true;
    b.ondragstart = (ev) => { ev.dataTransfer.setData('text/plain', w.id); ev.dataTransfer.effectAllowed = 'move'; dragId = w.id; };
    b.ondragend = () => { dragId = null; clearDrop(); refreshTabs(); };
    b.ondragover = (ev) => {
      if (!dragId || dragId === w.id) return;
      ev.preventDefault();
      clearDrop();
      b.classList.add(dropAfter(ev, b) ? 'drop-after' : 'drop-before');
    };
    b.ondrop = (ev) => {
      ev.preventDefault();
      if (!dragId || dragId === w.id) return;
      const ids = list.map((x) => x.id).filter((id) => id !== dragId);
      ids.splice(ids.indexOf(w.id) + (dropAfter(ev, b) ? 1 : 0), 0, dragId);
      clearDrop();
      wsPost('/workspaces/reorder', { ids }).then(refreshTabs);
    };
    b.ondblclick = () => renameWs(w);
    b.oncontextmenu = (ev) => menu(ev, [
      ['Rename', () => renameWs(w)],
      ['Notes folder…', () => notesWs(w)],
      ['Connection…', () => connectionWs(w.id)],
      ['Cost ceiling…', () => ceilingWs(w)],
      ...(jobSrcList.length ? [['Job sources…', () => openJobSources(w)]] : []),
      ['Stop all agents', () => stopAllWs(w.id)],
      [archiving.has(w.id) ? 'Archiving…' : 'Archive workspace', archiving.has(w.id) ? null : () => archiveWs(w), true, archiving.has(w.id) ? 'an archive of this workspace is running' : undefined],
    ]);
    return b;
  }), Object.assign(document.createElement('button'), { textContent: '+', title: 'New workspace', onclick: openNewWs }));
  if ($('job-sources').open) renderJobSources();
  $('tabs').scrollLeft = keepScroll;
  if (shownWs !== WS) $('tabs').querySelector('button.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  shownWs = WS;
}

export function switchTo(id) {
  $('tip').hidden = true; closeMenu();
  $('pclose').onclick(); // saves the open draft under the old workspace
  WS = id;
  $('dinput').value = '';
  $('dinput').oninput();
  try { localStorage.setItem('jarvis.ws', id); } catch {}
  setUserView(false);
  connect();
  openLoading();
  refreshTabs();
}
export const dropAgents = () => { agents.forEach((a, id) => { if (id !== ARBITER) { a.g.remove(); a.link.remove(); } }); agents.clear(); };
// The chat opens at once on a switch, with a placeholder: the snapshot may take seconds when the server is busy, and `ready` shows the real log. The old workspace's agents are dropped here, the snapshot replaces the placeholder (onopen clears it).
function openLoading() {
  dropAgents();
  agents.set(ARBITER, { agent: { id: ARBITER, name: 'Jarvis', status: 'idle', task: '', cwd: '' }, g: $('core'), log: [{ cls: 'meta', text: 'loading…' }], loaded: true });
  setReplaying(true);
  select(ARBITER);
}
export const setWS = (v) => (WS = v);
export const setEs = (v) => (es = v);
