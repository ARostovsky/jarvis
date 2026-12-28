import { WS } from './state.js';
import { ui } from './ui.js';
import { toast } from './util/toast.js';

// Server client: the POST helpers for the API routes.
export const postJson = (path, data, method = 'POST', keepalive = false) => fetch(path, { method, keepalive, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
export async function wsPost(path, data) {
  const r = await postJson(path, data);
  return { ok: r.ok, status: r.status, text: r.ok ? '' : await r.text(), json: r.ok ? await r.json().catch(() => null) : null };
}

export async function post(path, data, method = 'POST') {
  const r = await postJson(path, { ws: WS, ...data }, method).catch((e) => e);
  if (r instanceof Error) return toast(`${path.slice(1)} failed: ${r.message}`), false;
  if (r.ok) return true;
  if (r.status === 409 && path === '/api/delete') ui.askDirty(data.id, await r.text(), r.headers.get('x-can-commit') === 'true');
  else toast(`${path.slice(1)} failed: ${(await r.text()) || r.status}`);
  return false;
}

// PATCH with the same toasts as post; the squad switch and the metrics UI ride on PATCH.
export async function patch(path, data) {
  const r = await postJson(path, data, 'PATCH').catch((e) => e);
  if (r instanceof Error) return toast(`${path.slice(1)} failed: ${r.message}`), false;
  if (r.ok) return true;
  toast(`${path.slice(1)} failed: ${(await r.text()) || r.status}`);
  return false;
}

// The uniform honest-pending pattern for one button, the Check now pattern: while its handler runs,
// the button is disabled with aria-busy and its label swapped for the one turning glyph (no words,
// the frame and size untouched, the .busy spinner rule in composer.css), and a second click is a silent
// no-op. The label swap alone would shrink a wide button to a glyph-square and jump the layout, so the
// flight freezes the seat at the label's width. The label and the prior disabled state come back in
// finally, so a button that was off for its own reason (a clean form's SAVE, files not shown yet)
// stays off.
const busyBtns = new WeakSet();
export function busyClick(btn, fn) {
  if (!btn || busyBtns.has(btn)) return Promise.resolve(undefined);
  busyBtns.add(btn);
  const label = btn.textContent, was = btn.disabled, w = btn.getBoundingClientRect().width;
  if (w) btn.style.width = `${Math.ceil(w)}px`;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.classList.add('busy');
  const spin = document.createElement('span');
  spin.className = 'spinning';
  spin.textContent = '↻';
  btn.replaceChildren(spin);
  return (async () => {
    try { return await fn(); }
    finally { busyBtns.delete(btn); btn.classList.remove('busy'); btn.style.width = ''; btn.disabled = was; btn.removeAttribute('aria-busy'); btn.textContent = label; }
  })();
}
