import { orderedPanels, renderPanels } from './panels/body.js';
import { panelHidden, panelUiKey, setPanelHidden } from './panels/jobrows.js';
import { agents, ARBITER, debugLogs, panelMap, parentOf, selected, WS } from './state.js';
import { $, h, loadJson, saveJson } from './util/dom.js';

// Log filters, per agent, and the one card toggle. An agent without its own setting inherits from its parent, up
// to the arbiter. The `user` key renders no row: the user's own messages are never hidden, it only keeps the
// inherited filter machinery. The `card` key is no log filter: it hides the agent card's three detail rows
// (the System prompt, the Task and the Working folder) and their separator as one block, the card head stays.
// The menu shows three groups (Agent lines / Chat details / Panels), the rows alphabetical inside each.
/** @type {[string, string, boolean][]} */
const VIEW = [
  ['user', 'Inputs (your messages, tasks from the parent)', true],
  ['report', 'Reports from agents', false],
  ['outgoing', 'Messages to agents', true],
  ['tool', 'Tool calls', false],
  ['note', 'Board notes', true],
  ['card', 'Agent run details', false],
  ['cost', 'Costs', true],
  ['ts', 'Timestamps', false],
  ['pn', 'Pipeline notices', false],
];
/** The menu's row groups; the Panels group is built from the live panels and shows on the arbiter only. */
const GROUPS = [
  ['Agent lines', ['note', 'outgoing', 'pn', 'report', 'tool']],
  ['Chat details', ['card', 'cost', 'ts']],
];
const VIEW_DEFAULT = 'jarvis.view.default'; // global, all workspaces; below every per-agent setting
const viewKey = () => `jarvis.view.${WS}`;
const viewAll = () => loadJson(viewKey());
const saveView = (v) => saveJson(viewKey(), v);
/** @returns {any} */
function shown(id, k, all = viewAll()) {
  if (debugLogs) return true; // JARVIS_DEBUG_LOGS: every line and every panel shows, whatever the saved state says
  for (let cur = id; cur; cur = parentOf(cur)) if (all[cur]?.[k] !== undefined) return all[cur][k];
  return loadJson(VIEW_DEFAULT)[k] ?? VIEW.find((v) => v[0] === k)[2];
}
export function applyView() {
  if (!selected) return;
  const all = viewAll();
  // the Agent run details toggle carries no `hide-card` line filter: the panel-level class hides the card's detail rows
  $('panel').classList.toggle('hide-card', !shown(selected, 'card', all));
  for (const [k] of VIEW) if (k !== 'user' && k !== 'card') $('log').classList.toggle(`hide-${k}`, !shown(selected, k, all)); // `user` has no row: the user's own messages are never hidden
}
// This workspace's pipeline count from the workspaces poll: the Pipeline notices row shows only while the workspace has pipelines (the row never toggles what other notice lines say).
let pipelines = 0;
window.addEventListener('workspaces-poll', (ev) => { const w = /** @type {CustomEvent} */ (ev).detail?.workspaces?.find((x) => x.id === WS); pipelines = w?.pipelines ?? 0; });
// The menu's panel rows read in the effective strip order (the stored per-workspace order, rank the fallback), the
// same single source of truth the strip itself places by; hidden panels keep their slot there.
function renderViewMenu() {
  const id = selected, all = viewAll(), own = all[id] ?? {};
  const fk = $('viewMenu').contains(document.activeElement) ? document.activeElement.dataset.fk : null; // the rebuild below would drop the keyboard focus
  const row = (k) => {
    const label = VIEW.find((v) => v[0] === k)[1];
    const l = document.createElement('label');
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: shown(id, k, all) });
    if (debugLogs) c.disabled = true; // the flag forces every row shown: the click would only snap back, so the toggle does not pretend to answer
    c.dataset.fk = `v:${k}`;
    c.onchange = () => {
      const v = viewAll();
      v[id] = { ...v[id], [k]: c.checked };
      saveView(v);
      applyView();
      renderViewMenu();
    };
    l.append(c, label);
    if (own[k] === undefined && id !== ARBITER) l.append(Object.assign(document.createElement('small'), { textContent: 'inherited', style: 'opacity:.5' }));
    return l;
  };
  const head = (label) => Object.assign(document.createElement('div'), { textContent: label, style: 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding:6px 0 0' });
  const rows = [];
  for (const [label, keys] of GROUPS) {
    rows.push(head(label));
    for (const k of keys) if (k !== 'pn' || pipelines > 0) rows.push(row(k));
    rows.push(Object.assign(document.createElement('hr'), { className: 'sep' }));
  }
  const menuHead = Object.assign(document.createElement('div'), { textContent: id === ARBITER ? 'Jarvis (agents inherit this)' : `${agents.get(id)?.agent.name ?? id}`, style: 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding-bottom:4px' });
  // the forced state above needs its why in the menu, or it reads as a broken click; a restart without the flag ends it
  const dbg = debugLogs ? [Object.assign(document.createElement('div'), { textContent: 'JARVIS_DEBUG_LOGS on: every line and panel is forced shown, restart without it to change the view', style: 'font-size:12px;color:var(--cyan-dim);padding-bottom:4px' })] : [];
  const reset = Object.keys(own).length && id !== ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: 'RESET TO INHERITED', className: 'sbtn', onclick: () => { const v = viewAll(); delete v[id]; saveView(v); applyView(); renderViewMenu(); } })]
    : [];
  const saved = loadJson(VIEW_DEFAULT), same = VIEW.every(([k]) => saved[k] === shown(id, k, all));
  const setDefault = id === ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: same ? '✓ DEFAULT FOR ALL WORKSPACES' : 'USE AS DEFAULT FOR ALL WORKSPACES', disabled: same, className: 'sbtn', onclick: () => { saveJson(VIEW_DEFAULT, Object.fromEntries(VIEW.map(([k]) => [k, shown(id, k)]))); renderViewMenu(); } })]
    : [];
  const pr = id === ARBITER && panelMap.size ? [head('Panels'), ...orderedPanels([...panelMap.values()]).map((p) => {
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !panelHidden(p.panel.panelId, loadJson(panelUiKey())) });
    if (debugLogs) c.disabled = true; // same forced-shown state as the rows above
    c.dataset.fk = `p:${p.panel.panelId}`;
    c.onchange = () => { setPanelHidden(p.panel.panelId, !c.checked); renderPanels(); renderViewMenu(); };
    return h('label', '', c, p.panel.title);
  })] : [];
  $('viewMenu').replaceChildren(menuHead, ...dbg, ...rows, ...pr, ...reset, ...setDefault);
  if (fk) $('viewMenu').querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
}
$('pview').onclick = () => { renderViewMenu(); $('viewMenu').classList.toggle('open'); };
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#viewMenu, #pview')) $('viewMenu').classList.remove('open'); });
