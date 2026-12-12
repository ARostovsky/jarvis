import { $ } from './util/dom.js';
import { WS, dropAgents, es, setEs } from './tabs.js';
import { askDirty } from './sidebar.js';
import { handlers, setCurPos, setReplaying } from './events.js';
import { hotRows, panelMap, panelStatus, rowSeen } from './panels/jobrows.js';
import { toast } from './util/toast.js';

// Server client: the POST helpers, the per-workspace event stream and the Anthropic health stream.
export const postJson = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
export async function wsPost(path, data) {
  const r = await postJson(path, data);
  return { ok: r.ok, status: r.status, text: r.ok ? '' : await r.text(), json: r.ok ? await r.json().catch(() => null) : null };
}

export async function post(path, data) {
  const r = await postJson(path, { ws: WS, ...data }).catch((e) => e);
  if (r instanceof Error) return toast(`${path.slice(1)} failed: ${r.message}`), false;
  if (r.ok) return true;
  if (r.status === 409 && path === '/delete') askDirty(data.id, await r.text(), r.headers.get('x-can-commit') === 'true');
  else toast(`${path.slice(1)} failed: ${(await r.text()) || r.status}`);
  return false;
}


export function connect() {
  es?.close();
  panelMap.clear(); panelStatus.clear(); rowSeen.clear(); hotRows.clear(); $('panels').replaceChildren(); $('asks').replaceChildren(); // the old workspace's blocks must not show until the new snapshot arrives
  const mine = setEs(new EventSource(`/events?ws=${encodeURIComponent(WS)}`));
  es.onopen = () => {
    $('conn').textContent = 'LINK ONLINE';
    // Snapshot is replayed on every connect, so start clean.
    dropAgents();
    $('asks').replaceChildren();
    panelMap.clear(); panelStatus.clear(); rowSeen.clear(); hotRows.clear(); $('panels').replaceChildren();
    setReplaying(true);
  };
  es.onmessage = (m) => { if (es !== mine) return; const e = JSON.parse(m.data); setCurPos(e.pos ?? 0); handlers[e.type]?.(e); };
  es.onerror = () => { $('conn').textContent = 'LINK LOST · RETRYING'; };
}

// Anthropic service health: one global stream, separate from the per-workspace one.
new EventSource('/health').onmessage = (m) => {
  const h = JSON.parse(m.data);
  $('health').className = h.level;
  const l = h.local;
  const mine = l ? `Your Claude: ${l.ok ? 'ok' : l.kind} ${Math.round((Date.now() - l.at) / 60000)} min ago, ${l.latencyMs ? `, ${(l.latencyMs / 1000).toFixed(1)} s` : ''}` : 'Your Claude: no run recorded yet';
  $('health').title = [mine, `Anthropic status: ${h.description}`, ...h.incidents, `checked ${new Date(h.checked).toLocaleTimeString()}`].join('\n');
};
