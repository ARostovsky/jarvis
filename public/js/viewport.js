import { HOME, WS } from './state.js';
import { $, loadJson, saveJson } from './util/dom.js';

// ---- the map's view box, and where dragged nodes were left ----
const svg = $('view');
export const vb = { ...HOME };
export const applyVB = () => svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
// Until the user pans or zooms, keep every node in view.
export let userView = false;
export const screenAspect = () => { const r = $('view').getBoundingClientRect(); return r.width / r.height || 1.5; };

// The pins orbit reports its bounds (its own units, before its readable-size scale) here so the auto-fit keeps it in view; `refit` is set by the graph.
export const orbit = { box: null, refit: () => {} };
export const setUserView = (v) => (userView = v);

// Positions of dragged nodes survive page reloads.
export const posKey = () => `jarvis.positions.${WS}`;
export const savedPos = () => loadJson(posKey());
export const savePos = (id, p) => saveJson(posKey(), { ...savedPos(), [id]: p });

