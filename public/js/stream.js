import { handlers } from './events.js';
import { dropAgents } from './nodes.js';
import { es, hotRows, panelMap, panelStatus, rowSeen, setCurPos, setEs, setReplaying, WS } from './state.js';
import { $ } from './util/dom.js';

// The per-workspace event stream: every event goes to its handler in events.js.
let dropped = false; // a real stream drop: only then does a reconnect reload the page, so a fresh server's assets reach the tab

export function connect() {
  es?.close();
  panelMap.clear(); panelStatus.clear(); rowSeen.clear(); hotRows.clear(); $('panels').replaceChildren(); $('asks').replaceChildren(); // the old workspace's blocks must not show until the new snapshot arrives
  const mine = setEs(new EventSource(`/api/events?ws=${encodeURIComponent(WS)}`));
  es.onopen = () => {
    if (dropped) location.reload(); // stale tab after a server restart: refetch CSS and JS
    $('conn').textContent = 'Link online';
    // Snapshot is replayed on every connect, so start clean.
    dropAgents();
    $('asks').replaceChildren();
    panelMap.clear(); panelStatus.clear(); rowSeen.clear(); hotRows.clear(); $('panels').replaceChildren();
    setReplaying(true);
  };
  es.onmessage = (m) => { if (es !== mine) return; const e = JSON.parse(m.data); setCurPos(e.pos ?? 0); handlers[e.type]?.(e); };
  es.onerror = () => { dropped = true; $('conn').textContent = 'LINK LOST · RETRYING'; };
}
