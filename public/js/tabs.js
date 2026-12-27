import { wsPost } from './api.js';
import { openArchived, renderArchived } from './archived.js';
import { openConnections } from './connections.js';
import { openSquads, renderVia } from './squads.js';
import { loadRunnerSources, openRunnerSources, pendingProps, renderRunnerSources } from './runners.js';
import { loadMetricCollectors, metricCollectorsAt, openMetricCollectors, renderMetricCollectors } from './metric-collectors.js';
import { openWsSetup, syncWsSetup } from './wssetup.js';
import { closeMenu, menu } from './menu.js';
import { openNewWs } from './newws.js';
import { select } from './select.js';
import { METRICS_PANEL } from './panels/metrics-model.js';
import { panelHidden, panelUiKey } from './panels/jobrows.js';
import { renderPanels } from './panels/body.js';
import { agents, ARBITER, es, runnerSrcAt, runnerSrcList, setEs, setReplaying, setServerInfo, setWS, voice, WS, wsArbModel, wsConn, wsCost, wsMetricCollectors, wsRunnerSources, wsLive, wsNames, wsNotes, wsProject, wsSquad } from './state.js';
import { connect } from './stream.js';
import { renderTitle } from './title.js';
import { $, loadJson } from './util/dom.js';
import { copyText } from './util/toast.js';
import { setUserView } from './viewport.js';
import { archiveWs, archiving, renameWs, stopAllWs } from './wsops.js';
import { dropAgents } from './nodes.js';
import { applyWsPanel } from './panelgeom.js';
import { ui } from './ui.js';

// ---- workspaces (tabs) ----

// One text for the disabled Archiving menu item: its title and its visible sub line cannot drift apart.
const ARCHIVING_HINT = 'an archive of this workspace is running';

let tabsSig = '';
let shownWs = null;
let dragId = null;
const clearDrop = () => $('tabs').querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
const dropAfter = (ev, b) => ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2;
export let archivedCount = 0;
export async function refreshTabs() {
  let list, archived;
  try { const b = await (await fetch('/api/workspaces')).json(); ({ workspaces: list, archived } = b); setServerInfo(b); window.dispatchEvent(new CustomEvent('workspaces-poll', { detail: b })); } catch { return; } // the poll's one payload for every module that needs it (mdview's unread group), before any early return below
  $('mic').hidden = !voice;
  if (Date.now() - runnerSrcAt > 30000) loadRunnerSources(); // the server hashes every runner source folder per call: not on each 2 s poll
  if (Date.now() - metricCollectorsAt() > 30000) loadMetricCollectors(); // the same hashing cost for collector folders
  const cur = list.find((w) => w.id === WS);
  if (cur) { wsCost.usd = cur.costUsd ?? 0; wsCost.ceiling = cur.ceiling; renderTitle(); }
  const proj = wsProject.get(WS);
  wsNames.clear(); wsProject.clear(); wsRunnerSources.clear(); wsSquad.clear(); wsArbModel.clear(); wsConn.clear();
  wsNotes.clear(); wsLive.clear(); wsMetricCollectors.clear();
  list.forEach((w) => (wsNames.set(w.id, w.name), w.project && wsProject.set(w.id, w.project), w.runnerSources?.length && wsRunnerSources.set(w.id, w.runnerSources), w.metricCollectors?.length && wsMetricCollectors.set(w.id, w.metricCollectors), wsSquad.set(w.id, w.squadId), wsArbModel.set(w.id, w.arbiterModel), w.connectionId && wsConn.set(w.id, w.connectionId), w.notes && wsNotes.set(w.id, w.notes), w.arbiterLive && wsLive.add(w.id)));
  if (wsProject.get(WS) !== proj) renderPanels(); // the Metrics switch is per project: the panel drew with the fallback before the project was known
  renderTitle();
  renderVia(); // the label of the open workspace, also at load before the first connections answer
  renderArchived(archived);
  if (!list.length) { // zero workspaces is valid: show the empty screen, no event stream
    if (WS) $('pclose').onclick();
    setWS(null);
    renderVia();
    es?.close();
    setEs(null);
  } else {
    if (!list.some((w) => w.id === WS)) return switchTo(list[0].id);
    if (!es) connect();
  }
  document.body.classList.toggle('empty', !list.length);
  $('emptyArchive').hidden = !archived.length;
  archivedCount = archived.length;
  const pend = pendingProps().length;
  $('gear').title = pend ? `Settings, ${pend} proposal${pend === 1 ? '' : 's'} waiting for approval` : 'Settings';
  $('gear').classList.toggle('pending', !!pend);
  // Rebuilding every poll would swallow a click whose mousedown and mouseup straddle the rebuild.
  const metricsOff = (w) => panelHidden(METRICS_PANEL, loadJson(panelUiKey(w.id))); // its tab badge shows only while the panel does (the Metrics switch of the open workspace, the one config the client holds)
  const sig = JSON.stringify([WS, list, list.map(metricsOff), archived.length, runnerSrcList.map((p) => [p.name, p.status])]);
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
    if (w.waiting) b.append(Object.assign(document.createElement('span'), { className: 'dot wait', title: `${w.waiting} waiting for you`, ariaLabel: 'agent waiting' }));
    else if (w.running) b.append(Object.assign(document.createElement('span'), { className: 'dot run', title: `${w.running} running`, ariaLabel: 'agent running' }));
    // parked agents work passively in the background: the hollow cyan bead (Q22-E), a third dot shape, no alarm
    if (w.parked) b.append(Object.assign(document.createElement('span'), { className: 'dot park', title: `${w.parked} parked on background work`, ariaLabel: 'agents parked on background work' }));
    // report files sent to the user (send_report) and not opened yet: the amber dot of the ask pill, steady (the wait dot blinks)
    if (w.reports) b.append(Object.assign(document.createElement('span'), { className: 'dot report', title: `${w.reports} sent report file${w.reports === 1 ? '' : 's'} to read`, ariaLabel: 'unread reports' }));
    if (w.intercom) b.append(Object.assign(document.createElement('span'), { className: 'mail', textContent: w.intercom, title: `${w.intercom} unread message(s) from other workspaces` }));
    // the badge glyphs say their meaning in words to assistive tech: the title text with the glyph replaced
    const badgeAria = (panelId, text) => `${panelId === 'jobs' ? 'Jobs' : panelId}: ${text.replace(/◐\s*(\d+)/, '$1 need you').replace(/▶\s*(\d+)/, '$1 running').replace(/✕\s*(\d+)/, '$1 failed')}`;
    for (const p of w.panels ?? []) if (p.badge?.text && !(p.panelId === METRICS_PANEL && metricsOff(w))) b.append(Object.assign(document.createElement('span'), { className: `pbadge ${p.badge.level}`, textContent: p.badge.text, title: `${p.panelId === 'jobs' ? 'Jobs' : p.panelId}: ${p.badge.text}`, ariaLabel: badgeAria(p.panelId, p.badge.text) }));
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
      wsPost('/api/workspaces/reorder', { ids }).then(refreshTabs);
    };
    b.ondblclick = () => renameWs(w);
    b.oncontextmenu = (ev) => {
      // read when the menu opens, not when the tab renders: no re-render happens when an archive starts
      const arch = archiving.has(w.id), hint = arch ? ARCHIVING_HINT : undefined; // the tooltip of the disabled item only: no visible second line
      return menu(ev, [
        ['Copy hash id', () => copyText(w.id), false, w.id, '', false, w.id],
        ['Rename', () => renameWs(w)],
        '-',
        ['Workspace setup', () => openWsSetup(w)], // the single row of the workspace's own surfaces: the Notes folder and Squad facts live in that dialog
        '-',
        ['Stop all agents', () => stopAllWs(w.id), true, '', '', true],
        [arch ? 'Archiving…' : 'Archive workspace', arch ? null : () => archiveWs(w), true, hint],
      ], null, b); // anchored to the tab: the menu opens below it, never over it
    };
    return b;
  }), Object.assign(document.createElement('button'), { textContent: '+', title: 'New workspace', onclick: openNewWs }));
  if ($('runners').open) renderRunnerSources();
  if ($('collectors').open) renderMetricCollectors();
  syncWsSetup(list); // Workspace setup follows the workspace it was opened for (and closes when it disappears)
  $('tabs').scrollLeft = keepScroll;
  if (shownWs !== WS) $('tabs').querySelector('button.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  shownWs = WS;
}

export function switchTo(id) {
  closeMenu();
  $('pclose').onclick(); // saves the open draft under the old workspace
  setWS(id);
  applyWsPanel(); // the panel geometry is a per-workspace preference: the new workspace's own width applies
  $('dinput').value = '';
  $('dinput').oninput();
  try { localStorage.setItem('jarvis.ws', id); } catch {}
  setUserView(false);
  connect();
  openLoading();
  refreshTabs();
}
// The chat opens at once on a switch, with a placeholder: the snapshot may take seconds when the server is busy, and `ready` shows the real log. The old workspace's agents are dropped here, the snapshot replaces the placeholder (onopen clears it).
function openLoading() {
  dropAgents();
  agents.set(ARBITER, { agent: { id: ARBITER, name: 'Jarvis', status: 'idle', task: '', cwd: '' }, g: $('core'), log: [{ cls: 'meta', text: 'loading…' }], loaded: true });
  setReplaying(true);
  select(ARBITER);
}

// The settings menu behind the gear: the dialogs that are not about one workspace, alphabetical like the moon menu.
$('gear').onclick = (ev) => menu(ev, [
  ['Archived workspaces…', archivedCount ? () => openArchived() : null, false, 'No archived workspaces', archivedCount ? undefined : 'No archived workspaces'],
  ['Connections…', openConnections],
  ['Metric collectors…', () => openMetricCollectors()],
  ['Runners…', () => openRunnerSources()],
  ['Squads…', openSquads],
], null, ev.currentTarget);
Object.assign(ui, { refreshTabs, switchTo });

// Vertical wheel scrolls the tab strip sideways.
$('tabs').addEventListener('wheel', (ev) => { if (!ev.deltaY) return; ev.preventDefault(); $('tabs').scrollLeft += ev.deltaY; }, { passive: false });
// A drag that leaves a tab for a gap, an edge, the + button or the dragged tab itself is refused there: dragenter and dragleave fire where dragover does not, and the bubble dragover runs after the hovered tab's own handler, so a refused spot never keeps the last mark lit.
const refusedDrop = (ev) => { if (!(ev.target instanceof Element) || !ev.target.closest('button[draggable]')) clearDrop(); };
$('tabs').addEventListener('dragenter', refusedDrop);
$('tabs').addEventListener('dragleave', refusedDrop);
$('tabs').addEventListener('dragover', (ev) => { if (!ev.defaultPrevented) clearDrop(); });
refreshTabs();
setInterval(refreshTabs, 2000);
