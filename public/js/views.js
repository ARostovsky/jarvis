import { $, loadJson, saveJson } from './util/dom.js';
import { ARBITER, agents, selected } from './state.js';
import { WS } from './tabs.js';
import { h, panelMap, panelUiKey, setPanelUi } from './panels/jobrows.js';
import { renderPanels } from './panels/body.js';

// Log filters, per agent. An agent without its own setting inherits from its parent, up to the arbiter.
const VIEW = [
  ['user', 'Inputs (your messages, tasks from the parent)', true],
  ['report', 'Reports from sub-agents', false],
  ['outgoing', 'Messages sent to agents', true],
  ['tool', 'Tool calls', false],
  ['note', 'Board notes', true],
  ['cost', 'Cost', true],
  ['ts', 'Timestamps', false],
];
const VIEW_DEFAULT = 'jarvis.view.default'; // global, all workspaces; below every per-agent setting
const viewKey = () => `jarvis.view.${WS}`;
const viewAll = () => loadJson(viewKey());
const saveView = (v) => saveJson(viewKey(), v);
export const parentOf = (id) => (id === ARBITER ? null : agents.get(id)?.agent.parentId ?? ARBITER);
function shown(id, k, all = viewAll()) {
  for (let cur = id; cur; cur = parentOf(cur)) if (all[cur]?.[k] !== undefined) return all[cur][k];
  return loadJson(VIEW_DEFAULT)[k] ?? VIEW.find((v) => v[0] === k)[2];
}
export function applyView() {
  if (!selected) return;
  const all = viewAll();
  for (const [k] of VIEW) $('log').classList.toggle(`hide-${k}`, !shown(selected, k, all));
}
function renderViewMenu() {
  const id = selected, all = viewAll(), own = all[id] ?? {};
  const rows = VIEW.map(([k, label]) => {
    const l = document.createElement('label');
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: shown(id, k, all) });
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
  });
  const head = Object.assign(document.createElement('div'), { textContent: id === ARBITER ? 'Jarvis (agents inherit this)' : `${agents.get(id)?.agent.name ?? id}`, style: 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding-bottom:4px' });
  const reset = Object.keys(own).length && id !== ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: 'RESET TO INHERITED', style: 'border:1px solid var(--line);padding:4px 10px;margin-top:6px', onclick: () => { const v = viewAll(); delete v[id]; saveView(v); applyView(); renderViewMenu(); } })]
    : [];
  const saved = loadJson(VIEW_DEFAULT), same = VIEW.every(([k]) => saved[k] === shown(id, k, all));
  const setDefault = id === ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: same ? '✓ DEFAULT FOR ALL WORKSPACES' : 'USE AS DEFAULT FOR ALL WORKSPACES', disabled: same, style: `border:1px solid var(--line);padding:4px 10px;margin-top:6px;${same ? 'opacity:.5' : ''}`, onclick: () => { saveJson(VIEW_DEFAULT, Object.fromEntries(VIEW.map(([k]) => [k, shown(id, k)]))); renderViewMenu(); } })]
    : [];
  const pr = id === ARBITER && panelMap.size ? [h('div', '', 'Panels', ), ...[...panelMap.values()].map((p) => {
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !loadJson(panelUiKey())[p.panel.panelId]?.hidden });
    c.onchange = () => { setPanelUi(p.panel.panelId, { hidden: !c.checked }); renderPanels(); };
    return h('label', '', c, p.panel.title);
  })] : [];
  if (pr.length) pr[0].style.cssText = 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding:6px 0 0';
  $('viewMenu').replaceChildren(head, ...rows, ...pr, ...reset, ...setDefault);
}
$('pview').onclick = () => { renderViewMenu(); $('viewMenu').classList.toggle('open'); };
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#viewMenu, #pview')) $('viewMenu').classList.remove('open'); });
