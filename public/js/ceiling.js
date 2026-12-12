import { $ } from './util/dom.js';
import { ceilingDefault } from './state.js';
import { refreshTabs } from './tabs.js';
import { wsPost } from './api.js';

// Cost ceiling: empty = the default, 0 = none, else a number >= 0. The server checks it again.
export const ceilText = (t) => { t = t.trim().replace(/^\$/, ''); if (!t) return { v: null }; const n = Number(t); return Number.isFinite(n) && n >= 0 ? { v: n } : { err: 'Must be a number >= 0 (0 = no ceiling); leave empty for the default.' }; };
export const ceilShow = (input, err, msg) => { err.textContent = msg ?? ''; err.hidden = !msg; input.setAttribute('aria-invalid', msg ? 'true' : 'false'); };
$('wsCeil').addEventListener('input', () => ceilShow($('wsCeil'), $('wsCeilErr')));
$('ceilVal').addEventListener('input', () => ceilShow($('ceilVal'), $('ceilErr')));
let ceilFor = null;
export function ceilingWs(w) {
  ceilFor = w;
  $('ceilVal').value = w.ceilingUsd ?? '';
  $('ceilVal').placeholder = `default (${ceilingDefault > 0 ? ceilingDefault : 'none'})`;
  $('ceilNote').textContent = `Spent $${(w.costUsd ?? 0).toFixed(2)} of ${w.ceiling > 0 ? `$${w.ceiling}${w.ceilingUsd === null ? ' (default)' : ''}` : 'no ceiling'}. At the ceiling no new agent starts; running agents go on. Takes effect at once.`;
  ceilShow($('ceilVal'), $('ceilErr'));
  $('ceilDlg').showModal();
  $('ceilVal').select();
}
$('ceilForm').onsubmit = async (ev) => {
  if (ev.submitter?.value !== 'ok') return;
  const c = ceilText($('ceilVal').value);
  if (c.err) { ev.preventDefault(); ceilShow($('ceilVal'), $('ceilErr'), c.err); return $('ceilVal').focus(); }
  ev.preventDefault();
  const r = await wsPost('/workspaces/ceiling', { ws: ceilFor.id, ceiling: c.v });
  if (!r.ok) return ceilShow($('ceilVal'), $('ceilErr'), r.text || 'The ceiling was not saved.');
  $('ceilDlg').close();
  refreshTabs();
};
