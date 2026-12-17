import { WS } from './state.js';
import { ui } from './ui.js';
import { $ } from './util/dom.js';
import { toast } from './util/toast.js';

// Server client: the POST helpers, the per-workspace event stream and the Anthropic health stream.
export const postJson = (path, data, method = 'POST') => fetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
export async function wsPost(path, data) {
  const r = await postJson(path, data);
  return { ok: r.ok, status: r.status, text: r.ok ? '' : await r.text(), json: r.ok ? await r.json().catch(() => null) : null };
}

export async function post(path, data, method = 'POST') {
  const r = await postJson(path, { ws: WS, ...data }, method).catch((e) => e);
  if (r instanceof Error) return toast(`${path.slice(1)} failed: ${r.message}`), false;
  if (r.ok) return true;
  if (r.status === 409 && path === '/delete') ui.askDirty(data.id, await r.text(), r.headers.get('x-can-commit') === 'true');
  else toast(`${path.slice(1)} failed: ${(await r.text()) || r.status}`);
  return false;
}


// Anthropic service health: one global stream, separate from the per-workspace one.
new EventSource('/health').onmessage = (m) => {
  const h = JSON.parse(m.data);
  $('health').className = h.level;
  const l = h.local;
  const mine = l ? `Your Claude: ${l.ok ? 'ok' : l.kind} ${Math.round((Date.now() - l.at) / 60000)} min ago, ${l.latencyMs ? `, ${(l.latencyMs / 1000).toFixed(1)} s` : ''}` : 'Your Claude: no run recorded yet';
  $('health').title = [mine, `Anthropic status: ${h.description}`, ...h.incidents, `checked ${new Date(h.checked).toLocaleTimeString()}`].join('\n');
};
