import { post } from './api.js';
import { wsNames } from './state.js';
import { $, h } from './util/dom.js';

// ---- global memory promotes: the approval card above the chat ----
// A promote into the global memory tier never writes the tier: it stages a copy and waits for the user.
// Mirrors the runner-source and metric-collector approval flow; nothing here is editable, so the card
// needs no dirty guard.

// The staged text for the approval card's <pre>; resolves true once shown. Approving stays off until then.
async function loadCardText(name, hash, view) {
  try {
    const r = await fetch(`/api/memory-promotes/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash)}`);
    if (!r.ok) { view.textContent = `file failed: ${(await r.text()) || r.status}`; return false; }
    const j = await r.json();
    view.textContent = j.binary ? '(binary file, not shown)' : `${j.text ?? ''}${j.truncated ? `\n… (${j.totalLines} lines, cut)` : ''}`;
    return true;
  } catch { view.textContent = 'file failed'; return false; }
}

export function showMemoryProposal(e) {
  document.querySelector(`[data-memory-promote="${CSS.escape(e.name)}"]`)?.remove();
  const card = h('div', 'ask memory-promote');
  card.dataset.memoryPromote = e.name; card.dataset.hash = e.hash ?? '';
  const view = h('pre'); view.textContent = 'Loading file…';
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  const decide = (ok) => post(ok ? '/api/memory-promotes/approve' : '/api/memory-promotes/reject', { name: e.name, hash: e.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const approve = h('button', '', 'Approve'), reject = h('button', 'deny', 'Reject');
  const click = async (ok) => { approve.disabled = reject.disabled = true; if (!(await decide(ok))) approve.disabled = reject.disabled = false; }; // one decision per card: a second click would race the first
  approve.onclick = () => click(true); reject.onclick = () => click(false);
  approve.disabled = true; // the staged file must be on screen before Approve works
  loadCardText(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  card.append(...[
    h('div', '', `Global memory: ${e.name}`),
    e.summary && h('small', '', e.summary),
    h('small', '', `From workspace ${wsNames.get(e.from) ?? e.from}`),
    h('div', 'warn', 'Moves into the global memory tier, shared by every workspace, only when you approve it.'),
    e.hash && h('small', 'hash', `Content hash ${String(e.hash).slice(0, 12)}`),
    view, reason, approve, reject].filter(Boolean));
  $('asks').append(card);
}
