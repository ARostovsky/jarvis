import { WS } from './state.js';
import { ui } from './ui.js';
import { toast } from './util/toast.js';

// Server client: the POST helpers for the API routes.
export const postJson = (path, data, method = 'POST') => fetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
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

