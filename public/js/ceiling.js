import { wsPost } from './api.js';
import { ceilingDefault } from './state.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';

// Cost ceiling: empty = the default, 0 = none, else a number >= 0. The server checks it again.
export const ceilText = (t) => { t = t.trim().replace(/^\$/, ''); if (!t) return { v: null }; const n = Number(t); return Number.isFinite(n) && n >= 0 ? { v: n } : { err: 'Must be a number >= 0 (0 = no ceiling); leave empty for the default.' }; };
export const ceilShow = (input, err, msg) => { err.textContent = msg ?? ''; err.hidden = !msg; input.setAttribute('aria-invalid', msg ? 'true' : 'false'); };
$('wsCeil').addEventListener('input', () => ceilShow($('wsCeil'), $('wsCeilErr'))); // the New workspace form keeps its own field

// The Cost ceiling tab of Workspace setup: one field, saved by the Save tab of this tab (C8).
export function ceilingTab(host, { ws = null, onDirty = null } = {}) {
  let start = ws.ceilingUsd ?? null;
  const input = Object.assign(document.createElement('input'), { type: 'text', inputMode: 'decimal', value: start ?? '', className: 'ceil-in' });
  input.setAttribute('aria-label', 'Cost ceiling');
  input.placeholder = `default (${ceilingDefault > 0 ? ceilingDefault : 'none'})`;
  input.addEventListener('input', () => { ceilShow(input, err); onDirty?.(); });
  const err = h('p', 'ceil-err');
  err.setAttribute('role', 'alert');
  err.hidden = true;
  const box = h('div', 'sbox', h('div', 'sb-txt', h('div', 'sb-l', 'Cost ceiling'), h('div', 'sb-hint', 'Agents of this workspace stop when the total cost reaches it. Empty means no ceiling.')), h('div', 'sb-ctl', h('div', 'sb-stack', input, err), h('span', 'sb-unit', '$')));
  const spent = h('div', 'ceil-spent');
  const spentText = (w) => { spent.textContent = `Spent $${(w.costUsd ?? 0).toFixed(2)} of ${w.ceiling > 0 ? `$${w.ceiling}${w.ceilingUsd === null ? ' (default)' : ''}` : 'no ceiling'}. At the ceiling no new agent starts; running agents go on.`; };
  spentText(ws);
  host.append(h('div', 'rd-tab', h('h5', 'rd-h5', 'Cost ceiling', h('small', '', 'per workspace')), box, spent));
  const val = () => input.value.trim();
  const model = {
    count: () => (ceilText(val()).v === start ? 0 : 1), // through ceilText: "$5" and "5" are the same saved value, not an unsaved change
    discard: () => { input.value = start ?? ''; ceilShow(input, err); },
    next: () => input.focus(),
    save: async () => {
      const c = ceilText(val());
      if (c.err) { ceilShow(input, err, c.err); input.focus(); return false; }
      if (c.v === start) { ceilShow(input, err); return true; } // back at the saved value: nothing to send
      const r = await wsPost('/workspaces/ceiling', { ws: ws.id, ceiling: c.v });
      if (!r.ok) { ceilShow(input, err, r.text || 'The ceiling was not saved.'); return false; }
      start = c.v;
      ceilShow(input, err);
      ui.refreshTabs();
      return true;
    },
  };
  return { model, sync: (w) => spentText(w) };
}
