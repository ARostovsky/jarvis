import { renderPanels } from './panels/body.js';
import { groupsOn, hiddenSrc, setGroupsOn, setSrcHidden } from './panels/metrics-filter.js';
import { METRICS_PANEL } from './panels/metrics-model.js';
import { panelHidden, panelUiKey, setPanelHidden } from './panels/jobrows.js';
import { agents, ARBITER, panelMap, parentOf, selected, WS } from './state.js';
import { $, h, loadJson, saveJson } from './util/dom.js';

// Log filters, per agent. An agent without its own setting inherits from its parent, up to the arbiter.
/** @type {[string, string, boolean][]} */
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
/** @returns {any} */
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
  const fk = $('viewMenu').contains(document.activeElement) ? document.activeElement.dataset.fk : null; // the rebuild below would drop the keyboard focus
  const rows = VIEW.map(([k, label]) => {
    const l = document.createElement('label');
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: shown(id, k, all) });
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
  });
  const head = Object.assign(document.createElement('div'), { textContent: id === ARBITER ? 'Jarvis (agents inherit this)' : `${agents.get(id)?.agent.name ?? id}`, style: 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding-bottom:4px' });
  const reset = Object.keys(own).length && id !== ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: 'RESET TO INHERITED', style: 'border:1px solid var(--line);padding:4px 10px;margin-top:6px', onclick: () => { const v = viewAll(); delete v[id]; saveView(v); applyView(); renderViewMenu(); } })]
    : [];
  const saved = loadJson(VIEW_DEFAULT), same = VIEW.every(([k]) => saved[k] === shown(id, k, all));
  const setDefault = id === ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: same ? '✓ DEFAULT FOR ALL WORKSPACES' : 'USE AS DEFAULT FOR ALL WORKSPACES', disabled: same, style: `border:1px solid var(--line);padding:4px 10px;margin-top:6px;${same ? 'opacity:.5' : ''}`, onclick: () => { saveJson(VIEW_DEFAULT, Object.fromEntries(VIEW.map(([k]) => [k, shown(id, k)]))); renderViewMenu(); } })]
    : [];
  const pr = id === ARBITER && panelMap.size ? [h('div', '', 'Panels', ), ...[...panelMap.values()].flatMap((p) => {
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !panelHidden(p.panel.panelId, loadJson(panelUiKey())) });
    c.dataset.fk = `p:${p.panel.panelId}`;
    c.onchange = () => { setPanelHidden(p.panel.panelId, !c.checked); renderPanels(); renderViewMenu(); };
    const lab = h('label', '', c, p.panel.title);
    if (p.panel.panelId !== METRICS_PANEL || c.checked === false) return [lab];
    const hid = hiddenSrc(), names = (Array.isArray(p.panel.data?.sources) ? p.panel.data.sources : []).map((s) => s?.name).filter((n) => typeof n === 'string');
    const gb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: groupsOn() }); // per workspace, in the server-side layout config
    gb.dataset.fk = 'groups';
    gb.onchange = () => { setGroupsOn(gb.checked); renderPanels(); renderViewMenu(); };
    const gl = h('label', '', gb, 'Group headers'); gl.style.paddingLeft = '18px'; gl.dataset.opt = 'groups';
    const sub = h('div', '', gl, ...names.map((n) => { // one box per source, for this workspace only
      const b = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !hid.includes(n) });
      b.dataset.fk = `s:${n}`;
      b.onchange = () => { setSrcHidden(n, !b.checked); renderPanels(); renderViewMenu(); };
      const l = h('label', '', b, n); l.style.paddingLeft = '18px'; l.dataset.src = n;
      return l;
    }));
    sub.setAttribute('role', 'group'); sub.setAttribute('aria-label', 'Metrics panel options');
    return [lab, sub];
  })] : [];
  if (pr.length) pr[0].style.cssText = 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding:6px 0 0';
  $('viewMenu').replaceChildren(head, ...rows, ...pr, ...reset, ...setDefault);
  if (fk) $('viewMenu').querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
}
$('pview').onclick = () => { renderViewMenu(); $('viewMenu').classList.toggle('open'); };
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#viewMenu, #pview')) $('viewMenu').classList.remove('open'); });
