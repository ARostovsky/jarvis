import { busyClick, post } from './api.js';
import { askAddTab, askRemoveTab } from './ask.js';
import { wsNames } from './state.js';
import { h } from './util/dom.js';

// ---- global memory promotes: a tab of the ask dialog ----
// A promote into the global memory tier never writes the tier: it stages a copy and waits for the user.
// Mirrors the runner-source approval flow; nothing here is editable, so the pane needs no dirty guard.
const propKey = (e) => `${e.name}:${e.hash}`;

// The staged text for the pane's <pre>; resolves true once shown. Approving stays off until then.
async function loadCardText(name, hash, view) {
  try {
    const r = await fetch(`/api/memory-promotes/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash)}`);
    if (!r.ok) { view.textContent = `file failed: ${(await r.text()) || r.status}`; return false; }
    const j = await r.json();
    view.textContent = j.binary ? '(binary file, not shown)' : `${j.text ?? ''}${j.truncated ? `\n… (${j.totalLines} lines, cut)` : ''}`;
    return true;
  } catch { view.textContent = 'file failed'; return false; }
}

// The promote as a tab of the ask dialog: the pane carries the dataset markers (data-memory-promote,
// data-hash) that the runners.js gear-dot selector counts.
export function showMemoryProposal(e) {
  askRemoveTab(propKey(e)); // a re-proposal replaces its own tab, like the card flow replaced its card
  const pane = h('div', 'ask-pane memory-promote');
  const view = h('pre', 'mp-text'); view.textContent = 'Loading file…';
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  const decide = (ok) => post(ok ? '/api/memory-promotes/approve' : '/api/memory-promotes/reject', { name: e.name, hash: e.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const approve = h('button', 'btn pri', 'Approve'), reject = h('button', 'btn warn', 'Reject');
  approve.type = reject.type = 'button';
  // one decision per promote: the clicked button runs the busyClick pending (the spinner in its frozen
  // seat, the shared pattern of api.js), its pair locks for the flight; only a failed POST unlocks
  const decideClick = (b, ok) => () => {
    if (pane.dataset.decided) return;
    busyClick(b, async () => {
      pane.dataset.decided = '1';
      const other = b === approve ? reject : approve, was = other.disabled;
      other.disabled = true; other.setAttribute('aria-busy', 'true');
      if (!(await decide(ok))) { delete pane.dataset.decided; other.disabled = was; other.removeAttribute('aria-busy'); }
    });
  };
  approve.onclick = decideClick(approve, true); reject.onclick = decideClick(reject, false);
  approve.disabled = true; // the staged file must be on screen before Approve works
  loadCardText(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  pane.append(...[
    h('div', 'ask-pt', `Global memory: ${e.name}`),
    e.summary && h('small', '', e.summary),
    h('small', '', `From workspace ${wsNames.get(e.from) ?? e.from}`),
    h('div', 'warn', 'Moves into the global memory tier, shared by every workspace, only when you approve it.'),
    e.hash && h('small', 'hash', `Content hash ${String(e.hash).slice(0, 12)}`),
    view, reason, h('div', 'btn-pair', reject, approve)].filter(Boolean)); // Reject left, the Approve confirm rightmost
  askAddTab(propKey(e), pane, { dataset: { memoryPromote: e.name, hash: e.hash ?? '' } });
}
export const removeMemoryProposal = (e) => askRemoveTab(propKey(e));
