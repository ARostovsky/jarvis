import { WS } from '../state.js';
import { ui } from '../ui.js';

// The zone order of the panel strip: panel-order.json per workspace on the server (the metrics-ui.js pattern; the server side is panel-order.ts). The client keeps the open workspace's order in memory and PATCHes it once per drop; a null order means the built-in rank order until the first drag.
let order = null, have = ''; // have: the workspace whose order `order` is, '' while its GET is in flight or has failed (the next render retries)
export const panelOrder = () => (have !== WS && load(), order);
function load() {
  const ws = WS;
  have = ws; order = null;
  if (!ws) return;
  fetch(`/api/panels/ui?ws=${encodeURIComponent(ws)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((c) => { if (WS === ws) { order = Array.isArray(c?.order) && c.order.every((x) => typeof x === 'string') ? c.order : null; ui.schedulePanels?.(); } })
    .catch(() => { if (WS === ws) have = ''; }); // a failed load retries at the next render
}
// One drop, one PATCH: the server writes only on a diff, so a drop that changes nothing changes no file either.
export const setPanelOrder = (ids) => {
  order = ids; have = WS;
  fetch('/api/panels/ui', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ws: WS, order: ids }), keepalive: true }).catch(() => {});
  ui.schedulePanels?.();
};
