import { selected, WS } from './state.js';
import { $, loadJson, saveJson } from './util/dom.js';

export const drafts = loadJson('jarvis.drafts'); // unsent #dinput text per `${workspace}/${agent}`
export const draftKey = () => WS && selected && `${WS}/${selected}`;
export function setDraft(text = $('dinput').value) { const k = draftKey(); if (!k) return; if (text) drafts[k] = text; else delete drafts[k]; saveJson('jarvis.drafts', drafts); }
export function dropDrafts(ws) { for (const k in drafts) if (k.startsWith(`${ws}/`)) delete drafts[k]; saveJson('jarvis.drafts', drafts); }
export let unlocked = null; // `ws/id` of the agent whose guard the double-click lifted (select() clears it)
export const setUnlocked = (v) => (unlocked = v);
addEventListener('pagehide', () => setDraft());
