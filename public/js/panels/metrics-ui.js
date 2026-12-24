import { WS } from '../state.js';
import { ui } from '../ui.js';
import { withSrcHidden } from './metrics-model.js';

// Which metrics a panel shows: the layout lives on the server, one metrics-ui.json per workspace (the panel switch, hidden sources, the overrides against the script's defaults, the order, group headers, graphs; the server side is metric-collectors-ui.ts). The client keeps the config of the open workspace in memory and PATCHes it debounced: two open workspaces of one project do not see each other's changes live, a new one gets the latest at open. The Metrics tab of Workspace setup edits its own copy and saves it whole on its Save tab through applyMetricsUi(); everything the panel itself changes (the Graphs button, the settings popover of the head gear) still goes through the debounced setters here.
const DEFAULTS = { panel: true, hidden: [], over: {}, order: { s: [], m: {} }, groups: false, graphs: true };
let cfg = DEFAULTS, have = ''; // have: the workspace whose config `cfg` is, '' while its GET is in flight or has failed (the next render retries)
let ver = 0, timer = 0, pending = null; // pending: { ws, ui } of a save the debounce has not sent; `ver` feeds the redraw signature
export const metricsUi = () => (have !== WS && load(), cfg);
export const metricsUiSig = () => `${ver}:${JSON.stringify(cfg)}`;
const sendNow = () => { clearTimeout(timer); timer = 0; const p = pending; pending = null; return p ? fetch('/api/metric-collectors/ui', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p), keepalive: true }) : null; };
const send = () => { void sendNow(); };
// The Metrics tab of Workspace setup reads the file: the panel's not yet sent save must land first, or the tab
// would build on a stale layout and its own save would overwrite what the panel meant (a drag, a menu box).
export const flushMetricsUi = () => sendNow();
addEventListener('pagehide', send); // a reload or a close must not drop a save still in the debounce; keepalive lets the request outlive the page
function load() {
  const ws = WS;
  send(); // a pending save of the workspace just left must not land after its config was dropped
  have = ws; cfg = DEFAULTS;
  if (!ws) return;
  fetch(`/api/metric-collectors/ui?ws=${encodeURIComponent(ws)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((c) => { if (WS === ws) { cfg = { ...DEFAULTS, ...c }; ver++; ui.schedulePanels?.(); } })
    .catch(() => { if (WS === ws) have = ''; }); // a failed load retries at the next render
}
// Every change saves at once; a burst (a drag, menu clicks) shares one PATCH. An edit that changes nothing (a refused drop, a reset of an empty order) sends nothing: the server writes only on a diff anyway.
// shortcut: an edit before the GET of a just opened workspace resolves is sent as a patch on the defaults and overwrites the server file; the panel renders the defaults until the GET lands, so nothing is clickable that early.
function edit(fn) {
  metricsUi();
  const was = JSON.stringify(cfg);
  fn();
  if (JSON.stringify(cfg) === was) return;
  ver++; pending = { ws: have, ui: cfg };
  clearTimeout(timer); timer = setTimeout(send, 300);
}
export const setPanelOn = (on) => edit(() => { cfg.panel = on; });
// Sources this workspace hides in the panel: a list of names (not the visible ones, so a new source shows by default).
export const hiddenSrc = () => metricsUi().hidden;
export const setSrcHidden = (name, hide) => edit(() => { cfg.hidden = withSrcHidden(cfg.hidden, name, hide); });
// What the user changed against the script's own defaults: { "<source>/<metric id>": true | false }.
export const overOf = () => metricsUi().over;
// The order of the cards and of the tiles in them: { s: [source names], m: { "<source>": [metric ids] } }.
export const orderLoad = () => metricsUi().order;
export const orderSave = (o) => edit(() => { cfg.order = o; });
// Group headers in the cards (off by default) and the sparklines (on by default).
export const groupsOn = () => metricsUi().groups;
export const setGroupsOn = (on) => edit(() => { cfg.groups = on; });
export const graphsOn = () => metricsUi().graphs;
export const setGraphs = (on) => edit(() => { cfg.graphs = on; });
// A save from the Metrics tab of Workspace setup (its Save tab): the whole layout of one workspace replaces the
// in-memory copy, so the panel of the open workspace shows it at once.
export function applyMetricsUi(ws, saved) {
  if (ws !== WS) return; // a background workspace: the panel does not show it, its GET picks the file up later
  send(); // a pending debounced save of the same workspace must not land after the copy was replaced
  cfg = { ...DEFAULTS, ...saved };
  have = ws;
  ver++;
  ui.schedulePanels?.();
}
