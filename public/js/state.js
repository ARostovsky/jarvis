export const ARBITER = 'arbiter', R = 300; // internal id, shown as Jarvis
export const wsRunnerSources = new Map(); // workspace id -> its runner source allow-list (empty or unset = all approved)
export const wsMetricCollectors = new Map(); // workspace id -> its metric collector allow-list (empty or unset = all approved)
export const wsProject = new Map(); // workspace id -> project folder
export const wsNames = new Map(); // workspace id -> name, for messages between workspaces
export const wsSquad = new Map(); // workspace id -> the id of its squad, resolved by the server (own, else the file default)
export const wsConn = new Map(); // workspace id -> its own connection choice (unset = none; agents fall to it, then the squad arbiter's)
export const wsArbModel = new Map(); // workspace id -> the arbiter model of its squad
export let connList = { connections: [] }; // from /api/connections: { connections: PublicConnection[], login?: { effortMap?, models: ModelEntry[] } }, never a key
export const wsNotes = new Map(); // workspace id -> notes folder, for the RESET warning
export const wsLive = new Set(); // workspaces whose arbiter has a live session: only then RESET asks it to save first
export const who = (id) => (id === ARBITER ? 'jarvis' : wsNames.get(id) ?? id);
export const nameOf = (id) => (id === ARBITER ? 'Jarvis' : agents.get(id)?.agent.name);

export const agents = new Map(); // id -> { agent, g, link, log: [] }
export let selected = null;

export const pos = (id) => (id === 'user' ? { x: 0, y: 400 } : agents.get(id)?.p ?? { x: 0, y: 0 });
export let settingsModel = null, voice = false, voiceAutosend = true, voiceMaxS = 60
export function setServerInfo(b) { ({ settingsModel, voice, voiceAutosend, voiceMaxS = 60 } = b); } // arbiterModel is per workspace (wsArbModel); ceilingDefault is gone with the per-workspace ceiling
export const setSelected = (v) => (selected = v);
export const setConnList = (v) => (connList = v);
export let squadsStore = null; // the whole /api/squads store: public data, no secrets in it
export const setSquadsStore = (v) => (squadsStore = v);
export const squadList = () => (Array.isArray(squadsStore?.squads) ? squadsStore.squads : []);
export const HOME = { x: -600, y: -400, w: 1200, h: 800 };

// ---- shared mutable state: the open workspace, its event stream, replay flag, panel data, runner source list ----
export let WS = (() => { try { return localStorage.getItem('jarvis.ws'); } catch { return null; } })();
export let es = null;
export const setWS = (v) => (WS = v);
export const setEs = (v) => (es = v);
export let replaying = true, curPos = 0; // curPos: the log position of the live event being handled
export const setReplaying = (v) => (replaying = v);
export const setCurPos = (v) => (curPos = v);
export const panelMap = new Map(), panelStatus = new Map(); // panelId -> { panel, status, el, ... } / latest panel_status
export const rowSeen = new Map(), hotRows = new Set(); // job row key -> { state, t, fresh, turned } (last state change); `key@changeTime` of rows that failed live under a manual order
export let runnerSrcList = [], runnerSrcAt = 0; // approved, changed and pending runner sources from /api/runner-sources, and when they were fetched
export const wsCost = { usd: 0, ceiling: 0 };
export const kidsOf = (id) => [...agents.values()].filter((a) => (a.agent.parentId ?? ARBITER) === id && a.agent.id !== ARBITER);
export const parentOf = (id) => (id === ARBITER ? null : agents.get(id)?.agent.parentId ?? ARBITER);
export const setRunnerSrcList = (v) => (runnerSrcList = v);
export const setRunnerSrcAt = (v) => (runnerSrcAt = v);
export let debugLogs = false; // JARVIS_DEBUG_LOGS, from the state batch: on, every view toggle is checked and every panel shows, whatever the saved state says
export const setDebugLogs = (v) => (debugLogs = v);
