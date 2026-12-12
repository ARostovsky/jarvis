export const ARBITER = 'arbiter', R = 300; // internal id, shown as Jarvis
export const wsJobSources = new Map(); // workspace id -> its job source allow-list (empty or unset = all approved)
export const wsNames = new Map(); // workspace id -> name, for messages between workspaces
export const wsConn = new Map(); // workspace id -> its own connection id (none = the default)
export let connList = { default: null, connections: [] }; // from /connections; the API never sends a key
export const wsNotes = new Map(); // workspace id -> notes folder, for the RESET warning
export const wsLive = new Set(); // workspaces whose arbiter has a live session: only then RESET asks it to save first
export const who = (id) => (id === ARBITER ? 'jarvis' : wsNames.get(id) ?? id);
export const nameOf = (id) => (id === ARBITER ? 'Jarvis' : agents.get(id)?.agent.name);

export const agents = new Map(); // id -> { agent, g, link, log: [] }
export let selected = null;

export const pos = (id) => (id === 'user' ? { x: 0, y: 400 } : agents.get(id)?.p ?? { x: 0, y: 0 });
export let ceilingDefault = 50, settingsModel = null, arbiterModel = null, voice = false, voiceAutosend = true, voiceMaxS = 60
export function setServerInfo(b) { ({ settingsModel, arbiterModel, voice, voiceAutosend, voiceMaxS = 60, ceilingDefault } = b); }
export const setSelected = (v) => (selected = v);
export const setConnList = (v) => (connList = v);
export const HOME = { x: -600, y: -400, w: 1200, h: 800 };
