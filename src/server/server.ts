// Web UI server: SSE stream of bus events + JSON POST commands. Loopback only.
import './local-env.ts';
import { resolveFlag } from './env-flag.ts';
import { createServer, type IncomingMessage } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { localFile, openLocal, openAllowed, resolveRelative, DATA_DIR } from './local-file.ts';
import { listPins, addPin, updatePin, deletePin, reorderPins } from '../agents/pins.ts';
import { cronView } from '../crons/crons.ts';
import { LOGIN_ID, listConnections, createConnection, updateConnection, setDefaultConnection, testConnection } from '../agents/connections.ts';
import { listSquads, createSquad, updateSquad, deleteSquad, setDefaultSquad, resolveSquad, squadModelChanges, setContextPrompt } from '../agents/squads.ts';
import { skillsCatalog } from '../agents/skills.ts';
import { LOGIST_TEMPLATES } from '../agents/logist-templates.ts';
import { logLine, logSlow, slowRequestMs, startLagMonitor } from './perf.ts';
import { startGuard } from './tmpguard.ts';
import { startTelegram } from '../telegram/telegram-autostart.ts';
import { initTelegramConfig } from '../telegram/telegram-bridge.ts';
import { createIntent } from './create-intent.ts';
import { initRunnersConfig } from '../runners/runners-config.ts';
import { initCollectorConfig } from '../metric-collectors/metric-collectors-config.ts';
import { initPipelinesConfig } from '../pipeline/pipelines-config.ts';
import { initVoiceConfig, getVoiceConfig } from '../voice/voice-config.ts';
import { initConnectionsConfig } from '../agents/connections-config.ts';
import { initSquadsConfig } from '../agents/squads-config.ts';
import { health, current as healthNow } from './health.ts';
import { rotateLog } from './log-rotate.ts';
import { limitsFromEnv } from './limits.ts';
import { SETTINGS_MODEL, workspaces, stopRunners, stopSessions, loadWorkspaces, addWorkspace, renameWorkspace, reorderWorkspaces, setWorkspaceNotes, setWorkspaceConnection, setWorkspaceSquad, setWorkspaceMembers, removeConnection, changingConnections, archiveWorkspace, archivePreview, restoreWorkspace, markReportSeen, listRunnerSources, listRunnerSourceFiles, getRunnerSourceDetails, getRunnerSourceScreenshot, approveRunnerSource, rejectRunnerSource, setWorkspaceRunnerSources, setRunnerSourceSettings, setRunnerSourceConfig, setRunnerPollS, listRunnerRuns, runnerRunLog, listMetricCollectors, listMetricCollectorFiles, getMetricCollectorDetails, getMetricCollectorScreenshot, metricCollectorMetrics, metricCollectorHist, approveMetricCollector, rejectMetricCollector, setWorkspaceMetricCollectors, setMetricCollectorSettings, setMetricCollectorConfig, pollMetricCollector, approveMemoryPromote, rejectMemoryPromote, listMemoryPromotes, listMemoryPromoteFiles, getMetricsUi, setMetricsUi, getPanelOrder, setPanelOrder, listRunners, cancelRunner, pipelineOverview, pipelineStart, pipelinePause, setPipelineSpecSettings, pipelineResume, pipelineSetPool, pipelinePoolAuto, pipelineResolve, pipelineNext, pipelineManage, normPath, listArchived, recentFolders, projectNotes, archivedInfo, deleteArchived, askHaiku, probeSquad, pruneLogists, updateLoginSettingsWithSwaps, reliftSquadEdit, refreshSquadTools, DirtyWorktree, ARBITER_MODEL, seedBundledCollectors, type Workspace, type AskReply } from '../agents/agents.ts';

initRunnersConfig(); // a must-have fault in runners.json ends the process here, before the server listens
initCollectorConfig(); // the same for a must-have fault in metric-collectors.json
seedBundledCollectors(); // the bundled host-metrics collector: seeded once at start, an untouched install moves to the current template
initPipelinesConfig(); // the same for a must-have fault in pipelines.json
initVoiceConfig(); // the same for a must-have fault in voice.json
// connections.json and squads.json: warnings and the create line go to the log, a must-have fault ends the process here. A missing connections.json is fine (only the login runs), a missing squads.json is created from the example.
const connectionsBoot = initConnectionsConfig();
const squadsBoot = initSquadsConfig();
for (const w of [...connectionsBoot.warnings, ...squadsBoot.warnings]) logLine(w);
if (squadsBoot.created) logLine('squads config: created squads.json from the example squad');
if (squadsBoot.seeded.length) logLine(`connections: seeded the Anthropic login catalog (${squadsBoot.seeded.join(', ')})`);
const fatalConfig = [...connectionsBoot.fatal, ...squadsBoot.fatal];
if (fatalConfig.length) {
  for (const m of fatalConfig) process.stderr.write(`${m}\n`);
  process.exit(1);
}
// telegram.json is created with the example defaults when missing; the bridge child is its only reader, so a fault in it never stops the server.
const telegramCreated = initTelegramConfig();
if (telegramCreated) logLine(`telegram config: created ${telegramCreated} with defaults`);
const PORT = Number(process.env.PORT ?? 7777);
const ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
// GETs that read local data (files, screenshots): a foreign page can embed them as <img>/<iframe> and learn from onload/size what exists. Only our own page may read them.
function ownPage(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin' || site === 'none';
  const from = req.headers.origin ?? req.headers.referer; // no fetch metadata (old clients, tests): a sent Origin/Referer must be ours
  return !from || ORIGINS.has(from.replace(/^(https?:\/\/[^/]+).*$/, '$1'));
}
// Voice input is opt-in: voice.ts is not even loaded unless JARVIS_VOICE is on (the env flag, like JARVIS_TELEGRAM). The /api/voice routes and `voice` in /api/workspaces appear once its preflight passed (after listen, so a slow preflight never delays the start).
let voice: { maxS: number } | undefined;
const PUBLIC = resolve(import.meta.dirname, '..', '..', 'public');
const ASSET_TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
// The UI is static: index.html at `/`, modules under /js/, styles under /css/, favicon.svg at the root. A strict name pattern (no `%`, no `..`, no dot-segments) and a check that the resolved file lies in public/ keep it from serving anything else; a directory or an unknown path is a plain 404, never index.html.
function asset(pathname: string): { file: string; type: string; etag: string } | undefined {
  if (pathname !== '/' && !/^\/(js|css)\/[\w-]+(\/[\w-]+)*\.(js|css|svg|json)$/.test(pathname) && !/^\/[\w-]+\.(svg|json)$/.test(pathname)) return undefined;
  const file = resolve(PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1));
  if (!file.startsWith(PUBLIC + sep)) return undefined;
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) return undefined;
  return { file, type: ASSET_TYPES[extname(file)], etag: `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"` };
}

const MAX_PINS_BODY = 1_000_000; // characters; only /api/pins/* is capped, /api/send and /api/say carry pasted text of any size
async function body(req: IncomingMessage, max = Infinity): Promise<any> {
  let s = '', big = false;
  for await (const chunk of req) { if (!big) s += chunk; if (s.length > max) { big = true; s = ''; } } // an oversized body is read and dropped, not kept, so the client still gets the 413
  if (big) throw Object.assign(new Error('request body too large'), { status: 413 });
  try { return JSON.parse(s || '{}'); } catch { throw new Error('invalid JSON'); } // the parser's own message quotes part of the body, which is never logged
}

function ws(id: unknown): Workspace {
  const w = workspaces.get(String(id));
  if (!w) throw new Error(`no workspace ${id}`);
  return w;
}

// The pins list of a workspace: that of its project (key = normalized project path), the global one without a project. An unknown workspace is a 404.
function pinScope(id: unknown): string | undefined {
  const w = workspaces.get(String(id));
  if (!w) throw Object.assign(new Error(`no workspace ${id}`), { status: 404 });
  return w.meta.project ? normPath(w.meta.project) : undefined;
}

// AskUserQuestion reply from the UI: keep only the known string fields.
const obj = (v: unknown): object => (v && typeof v === 'object' ? v : {});
const strings = (v: unknown, keys?: string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(obj(v)).filter(([k, x]) => x != null && (!keys || keys.includes(k))).map(([k, x]) => [k, String(x)]));
const replyOf = (b: any): AskReply | undefined =>
  b.answers ? { answers: strings(b.answers), annotations: Object.fromEntries(Object.entries(obj(b.annotations)).map(([q, x]) => [q, strings(x, ['preview', 'notes'])])) } : undefined;

// Own line (not logSlow's): it also tells the size, which is what makes a snapshot slow. bytes counts characters, close enough.
function logSnapshot(ws: string, events: number, bytes: number, took: number) {
  if (took >= slowRequestMs()) logLine(`slow snapshot ${ws} ${events} events ${bytes} bytes ${Math.round(took)}ms`);
}

// Each returns a JSON-able value or nothing (204).
const commands: Record<string, (b: any) => unknown | Promise<unknown>> = {
  '/api/workspaces': (b) => addWorkspace(String(b.name || 'Untitled'), b.project ? String(b.project) : undefined, { model: b.model || undefined, effort: b.effort || undefined }, b.notes ? String(b.notes) : undefined, undefined, b.connectionId ? String(b.connectionId) : undefined, undefined, b.squadId ? String(b.squadId) : undefined).meta,
  // For the Telegram bridge: is this text a request to create a workspace, and with what. The answer is only data; the bridge checks it and calls /api/workspaces.
  '/api/intent/create': (b) => createIntent(String(b.text ?? ''), askHaiku),
  '/api/workspaces/rename': (b) => renameWorkspace(String(b.ws), String(b.name ?? '')),
  '/api/workspaces/reorder': (b) => reorderWorkspaces(Array.isArray(b.ids) ? b.ids.map(String) : []),
  '/api/workspaces/notes': (b) => setWorkspaceNotes(String(b.ws), b.notes ? String(b.notes) : undefined),
  '/api/workspaces/connection': (b) => setWorkspaceConnection(String(b.ws), b.connectionId ? String(b.connectionId) : undefined),
  // The context prompt rides the same body (contextPrompt, the store-level squads map): it is written after
  // the connection itself, so the create sets it under the id the write just made and the update under the
  // id that already exists. An empty text deletes the key; the field left out leaves it alone. The login
  // route writes its key under the reserved LOGIN_ID.
  '/api/connections/create': (b) => { const c = createConnection(b); if (b.contextPrompt !== undefined) setContextPrompt(c.id, String(b.contextPrompt)); return c; },
  '/api/connections/update': (b) => changingConnections(() => { const c = updateConnection(String(b.id), b); if (b.contextPrompt !== undefined) setContextPrompt(c.id, String(b.contextPrompt)); return c; }),
  // The Anthropic login settings record (key ''): its own route, so a login save never collides with a stored-connection save.
  // A model a squad still names under no connection cannot be removed; a swap the body carries (a row renamed
  // in place) rewrites those references to the new id and re-lifts the sessions on the old one (agents.ts).
  '/api/connections/login/update': async (b) => { const r = await updateLoginSettingsWithSwaps(b); if (b.contextPrompt !== undefined) setContextPrompt(LOGIN_ID, String(b.contextPrompt)); return r; },
  '/api/connections/delete': (b) => removeConnection(String(b.id)),
  '/api/connections/default': (b) => changingConnections(() => setDefaultConnection(b.id ? String(b.id) : null)),
  '/api/connections/test': (b) => testConnection(b),
  // The health dot's explicit probe (the click). {ws}: the plan 3.9 status probe, one cheap call through the
  // connection of that workspace's squad; the outcome lands like a real run. Any other body: the /api/connections/test
  // shape, a full unsaved connection input the dialog checks (an id probes the stored entry).
  '/api/connections/probe': (b) => b.ws !== undefined ? probeSquad(ws(b.ws).meta.squadId) : testConnection({ ...b, ...(b.model ? { models: [{ id: String(b.model), capabilities: {} }] } : {}) }),
  // Every squad write pushes the fresh spawn_agent into the live sessions right after the store write
  // (refreshSquadTools in agents.ts), so no restart follows a Squads dialog save.
  '/api/squads/create': (b) => { const s = createSquad(b); refreshSquadTools(); return s; },
  // A logist dropped from the squad releases its registry entry at once; a role, logist or arbiter whose
  // model id changed re-lifts the sessions still running the old one (reliftCore in agents.ts).
  '/api/squads/update': async (b) => {
    const id = String(b.id);
    const before = listSquads().squads.find((q) => q.id === id);
    const squad = updateSquad(id, b);
    pruneLogists();
    const changes = squadModelChanges(before, squad);
    if (changes) await reliftSquadEdit(id, changes);
    refreshSquadTools();
    return squad;
  },
  // The delete is refused while a live workspace names the squad; the guard's message names them.
  '/api/squads/delete': (b) => { deleteSquad(String(b.id), [...workspaces.values()].filter((w) => w.meta.squadId === String(b.id)).map((w) => w.meta.name)); pruneLogists(); refreshSquadTools(); },
  '/api/squads/default': (b) => { setDefaultSquad(String(b.id)); refreshSquadTools(); },
  '/api/pins/add': (b) => addPin(pinScope(b.ws), b),
  // The Crons tab of Workspace setup: the same store the arbiter's cron tools write, the same one-line
  // refusals (cronProblem), the same republish of the panel. A create over the cap fails with the
  // store's own reason; a changed schedule starts from now (the store's update rule).
  '/api/crons': (b) => ws(b.ws).crons.create(b),
  '/api/pins/update': (b) => updatePin(pinScope(b.ws), String(b.id), b),
  '/api/pins/delete': (b) => deletePin(pinScope(b.ws), String(b.id)),
  '/api/pins/reorder': (b) => reorderPins(pinScope(b.ws), Array.isArray(b.ids) ? b.ids.map(String) : [], b.sides && typeof b.sides === 'object' ? b.sides : {}),
  '/api/workspaces/archive': (b) => archiveWorkspace(String(b.ws), b.commit === true),
  '/api/workspaces/archive/preview': (b) => archivePreview(String(b.ws)),
  '/api/workspaces/restore': (b) => restoreWorkspace(String(b.id)),
  '/api/workspaces/archived/info': (b) => archivedInfo(String(b.id)),
  '/api/workspaces/archived/delete': (b) => deleteArchived(String(b.id), String(b.name ?? '')),
  // Relative chat paths to absolute ones (null = no match), for the links; the policy is the one of /api/local-file. At most 50 per call.
  '/api/local-file/resolve': (b) => { const bases = ws(b.ws).fileBases(); return Object.fromEntries((Array.isArray(b.paths) ? b.paths.slice(0, 50) : []).map((p: unknown) => [String(p), resolveRelative(String(p), bases) ?? null])); },
  '/api/say': (b) => ws(b.ws).tellArbiter(String(b.text)),
  '/api/answer': (b) => ws(b.ws).answerAsk(String(b.reqId), Boolean(b.allow), replyOf(b)),
  '/api/send': (b) => ws(b.ws).sendToAgent(String(b.id), String(b.text), 'user'),
  '/api/stop': (b) => ws(b.ws).stopAgent(String(b.id)),
  '/api/compact': (b) => ws(b.ws).compactAgent(String(b.id)),
  '/api/reset': (b) => ws(b.ws).resetArbiterNow(),
  '/api/stopall': (b) => ws(b.ws).stopAll(),
  '/api/config': (b) => ws(b.ws).configure(String(b.id), { model: b.model ? String(b.model) : undefined, effort: b.effort || undefined }),
  '/api/delete': (b) => ws(b.ws).deleteAgent(String(b.id), b.dirty === 'commit' || b.dirty === 'discard' ? b.dirty : undefined),
  '/api/runner-sources/approve': (b) => approveRunnerSource(String(b.name), String(b.hash)),
  '/api/runner-sources/reject': (b) => rejectRunnerSource(String(b.name), String(b.hash), b.reason ? String(b.reason) : undefined),
  '/api/metric-collectors/approve': (b) => approveMetricCollector(String(b.name), String(b.hash)),
  '/api/metric-collectors/reject': (b) => rejectMetricCollector(String(b.name), String(b.hash), b.reason ? String(b.reason) : undefined),
  '/api/metric-collectors/poll': (b) => pollMetricCollector(b),
  '/api/memory-promotes/approve': (b) => approveMemoryPromote(String(b.name), String(b.hash)),
  '/api/memory-promotes/reject': (b) => rejectMemoryPromote(String(b.name), String(b.hash), b.reason ? String(b.reason) : undefined),
  '/api/runners/cancel': (b) => cancelRunner(b.ws, b.source, b.runnerId),
  '/api/panels/action': ({ ws: id, panelId, action, ...args }) => {
    const p = String(panelId);
    // The pipeline panel's controls live under /api/pipelines now; a stale UI gets a loud 404, not a silent no-op.
    if (p.startsWith('pipeline:')) throw Object.assign(new Error(`pipeline actions moved to /api/pipelines (panel ${p})`), { status: 404 });
    return ws(id).panels.runAction(p, String(action), args);
  },
  '/api/board': (b) => void ws(b.ws).postNote('user', Array.isArray(b.to) ? b.to.map(String) : ['all'], String(b.text)),
  // The docs dialog's strip registry (mdview.js): one write per strip change, journaled as docs_* events
  // so the strip survives a restart and a browser change; the workspaces poll reads it back (summary().docs).
  '/api/docs': (b) => void ws(b.ws).docsOp(b.op),
  // Soft restart: the answer goes out at once, the handoff runs on its own (softRestart below). All other commands answer 503 while it runs.
  '/api/restart': () => (void softRestart(), { restarting: true }),
};

// Same checks as `commands`, for PATCH.
const patches: Record<string, (b: any) => unknown | Promise<unknown>> = {
  '/api/runner-sources/enabled': (b) => setWorkspaceRunnerSources(String(b.ws), b.runnerSources),
  '/api/runner-sources/settings': (b) => setRunnerSourceSettings(b),
  '/api/runner-sources/config': (b) => setRunnerSourceConfig(b),
  '/api/metric-collectors/enabled': (b) => setWorkspaceMetricCollectors(String(b.ws), b.metricCollectors),
  '/api/metric-collectors/settings': (b) => setMetricCollectorSettings(b),
  '/api/metric-collectors/config': (b) => setMetricCollectorConfig(b),
  '/api/metric-collectors/ui': (b) => setMetricsUi(String(b.ws), b.ui),
  '/api/panels/ui': (b) => setPanelOrder(String(b.ws), b.order),
  '/api/runners': (b) => setRunnerPollS(b.ws, b.runnerId, b.pollS),
  '/api/pipelines/settings': (b) => setPipelineSpecSettings(b),
  // undefined squadId = the squads file's default; agents.ts restarts the sessions under the new squad. The
  // spawn-tool push covers the sessions a restart does not (the connection key stayed the same).
  '/api/workspaces/squad': async (b) => { await setWorkspaceSquad(String(b.ws), b.squadId ? String(b.squadId) : undefined); refreshSquadTools(); },
  // The per-workspace overrides of the squad members' disabled flags (an empty object clears them) and of the
  // squad's cost ceiling (ceilingUsd: a positive number, absent or empty removes it). The overrides change the
  // spawn tool's role list, so the write pushes it too.
  '/api/workspaces/members': (b) => { const out = setWorkspaceMembers(String(b.ws), b.members, b.ceilingUsd); refreshSquadTools(); return out; },
};

// The cron routes whose id rides in the path: PATCH updates one entry, DELETE removes it (the store
// also drops a still-queued tick). The body carries the workspace id, like every other route.
const cronId = (pathname: string): string | undefined => /^\/api\/crons\/([^/]+)$/.exec(pathname)?.[1];

// The pipeline panel's controls, moved here from /panels/action. The pid rides in the path; the workspace id in the body. The spec file reloads on its own (drift tick), so no reload route exists.
function pipelinePost(pathname: string): ((b: any) => unknown) | undefined {
  if (pathname === '/api/pipelines/start') return (b) => pipelineStart(b.ws, b.spec);
  const m = /^\/api\/pipelines\/([^/]+)\/(pause|resume|pool|resolve|next|manage)$/.exec(pathname);
  if (!m) return undefined;
  const [, pid, action] = m;
  if (action === 'pause') return (b) => pipelinePause(b.ws, pid, b.reason);
  if (action === 'resume') return (b) => pipelineResume(b.ws, pid);
  if (action === 'pool') return (b) => (b.auto ? pipelinePoolAuto(b.ws, pid) : pipelineSetPool(b.ws, pid, b.value));
  if (action === 'resolve') return (b) => pipelineResolve(b.ws, pid, b);
  if (action === 'manage') return (b) => pipelineManage(b.ws, pid, b);
  return (b) => pipelineNext(b.ws, pid);
}

// Voice errors carry their own status (409 busy, 500 no pw-record); anything else is a 400.
const statusOf = (e: unknown) => { const s = (e as any)?.status; return Number.isInteger(s) && s >= 400 && s < 600 ? s : 400; };

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  // DNS rebinding: a foreign site resolved to 127.0.0.1 sends its own name as Host, and could otherwise read /api/workspaces and /api/events.
  if (!ORIGINS.has(`http://${req.headers.host}`)) return void res.writeHead(403).end();
  // Slow-request log: method, path (no query, no body) and status; the long-lived streams are not requests in this sense.
  if (url.pathname !== '/api/events' && url.pathname !== '/api/health') {
    const t0 = performance.now();
    res.on('close', () => logSlow(`request ${req.method} ${url.pathname} ${res.statusCode}`, undefined, performance.now() - t0, res.writableFinished, slowRequestMs()));
  }
  const page = req.method === 'GET' ? asset(url.pathname) : undefined;
  if (page) {
    // no-cache + ETag: the browser revalidates on every load and gets a 304 while the file is unchanged.
    const headers = { 'content-type': `${page.type}; charset=utf-8`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', etag: page.etag };
    if (req.headers['if-none-match'] === page.etag) res.writeHead(304, headers).end();
    else res.writeHead(200, headers).end(readFileSync(page.file));
  } else if (req.method === 'GET' && url.pathname === '/api/workspaces') {
    // Each workspace carries its squad (resolved: own id, else the file's default) and the arbiter model of that squad.
    const body = {
      workspaces: [...workspaces.values()].map((w) => {
        const squad = resolveSquad(w.meta.squadId);
        return { ...w.summary(), squadId: squad?.id ?? null, squadLabel: squad?.name ?? null, arbiterModel: squad?.arbiter?.model ?? ARBITER_MODEL };
      }),
      archived: listArchived(), settingsModel: SETTINGS_MODEL, voice: !!voice, voiceAutosend: getVoiceConfig().autosend, voiceMaxS: voice?.maxS
    };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  } else if (req.method === 'GET' && url.pathname === '/api/connections') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(listConnections()));
  } else if (req.method === 'GET' && url.pathname === '/api/squads') {
    // The whole store is public (no secrets in it, unlike connections.json): the squad dialog reads it as-is.
    // logistTemplates and skillsCatalog (the attachable skills of the store's plugins plus the user skills
    // folder) ride along so the dialog pickers need no hardcoded UI copy.
    const store = listSquads();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ...store, logistTemplates: LOGIST_TEMPLATES, skillsCatalog: skillsCatalog(store.plugins) }));
  } else if (req.method === 'GET' && url.pathname === '/api/pins') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    try { const body = JSON.stringify(listPins(pinScope(url.searchParams.get('ws')))); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/crons') {
    // The Crons tab list, in the store's own order, plus the workspace's agent ids for the Agent select.
    if (!ownPage(req)) return void res.writeHead(404).end();
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    try { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ crons: w.crons.list().map(cronView), agents: w.agentIds() })); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/panels') {
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    w.refreshOpenItems(); // re-read the file: the watcher may lag
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(w.panels.panels()));
  } else if (req.method === 'GET' && (url.pathname === '/api/runner-sources' || url.pathname === '/api/runner-sources/files' || url.pathname === '/api/runner-sources/details')) {
    try {
      const out = url.pathname === '/api/runner-sources' ? listRunnerSources() : url.pathname === '/api/runner-sources/details' ? getRunnerSourceDetails(url.searchParams.get('name') ?? '') : listRunnerSourceFiles(url.searchParams.get('name') ?? '', url.searchParams.get('hash') ?? '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && (url.pathname === '/api/memory-promotes' || url.pathname === '/api/memory-promotes/files')) {
    try {
      const out = url.pathname === '/api/memory-promotes' ? listMemoryPromotes() : listMemoryPromoteFiles(url.searchParams.get('name') ?? '', url.searchParams.get('hash') ?? '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && (url.pathname === '/api/runner-sources/runs' || url.pathname === '/api/runner-sources/runs/log')) {
    // Run logs read local data: like the screenshots, only our own page may read them.
    if (!ownPage(req)) return void res.writeHead(404).end();
    try {
      if (url.pathname === '/api/runner-sources/runs') {
        const out = JSON.stringify(listRunnerRuns(url.searchParams.get('name'), url.searchParams.get('ws')));
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out);
      } else if (url.searchParams.get('download') === '1') {
        const { text } = runnerRunLog(url.searchParams.get('name'), url.searchParams.get('run'), 0);
        const name = url.searchParams.get('name') ?? '', run = url.searchParams.get('run') ?? '';
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text), 'content-disposition': `attachment; filename="${name}-${run}.log"`, 'x-content-type-options': 'nosniff' }).end(text);
      } else {
        const out = JSON.stringify(runnerRunLog(url.searchParams.get('name'), url.searchParams.get('run'), url.searchParams.get('from')));
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out);
      }
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/metric-collectors/metrics') {
    // One async handler among sync ones: it falls back to the sample log, whose read is async (the file can be over 100 MB).
    try {
      const out = JSON.stringify(await metricCollectorMetrics(url.searchParams.get('name') ?? ''));
      res.writeHead(200, { 'content-type': 'application/json' }).end(out);
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && (url.pathname === '/api/metric-collectors' || url.pathname === '/api/metric-collectors/files' || url.pathname === '/api/metric-collectors/details' || url.pathname === '/api/metric-collectors/hist')) {
    try {
      const out = url.pathname === '/api/metric-collectors' ? listMetricCollectors(url.searchParams.get('ws') ?? '') : url.pathname === '/api/metric-collectors/details' ? getMetricCollectorDetails(url.searchParams.get('name') ?? '') : url.pathname === '/api/metric-collectors/hist' ? metricCollectorHist(url.searchParams.get('ws') ?? '', url.searchParams.get('name') ?? '', url.searchParams.get('id') ?? '') : listMetricCollectorFiles(url.searchParams.get('name') ?? '', url.searchParams.get('hash') ?? '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/metric-collectors/ui') {
    // The layout of the workspace, seeded at its first open (see metric-collectors-ui.ts).
    try { const out = JSON.stringify(getMetricsUi(url.searchParams.get('ws') ?? '')); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/panels/ui') {
    // The zone order of the workspace strip, seeded at its first open; no file reads as no order (see panel-order.ts).
    try { const out = JSON.stringify(getPanelOrder(url.searchParams.get('ws') ?? '') ?? { order: null }); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/runners') {
    try { const out = JSON.stringify(listRunners(url.searchParams.get('ws'))); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/pipelines') {
    // The spec catalog and the running pipelines of one workspace, for the pipeline panel and the Pipelines dialog.
    try { const out = JSON.stringify(pipelineOverview(url.searchParams.get('ws'))); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/runner-sources/screenshot') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    try {
      const { type, data } = getRunnerSourceScreenshot(url.searchParams.get('name') ?? '');
      res.writeHead(200, { 'content-type': type, 'content-length': data.length, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-cache' }).end(data);
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/metric-collectors/screenshot') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    try {
      const { type, data } = getMetricCollectorScreenshot(url.searchParams.get('name') ?? '');
      res.writeHead(200, { 'content-type': type, 'content-length': data.length, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-cache' }).end(data);
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/local-file') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    const f = localFile(url.searchParams.get('path') ?? '');
    if (!f) return void res.writeHead(404).end();
    markReportSeen(url.searchParams.get('path') ?? ''); // a served file that sits in this workspace's report queue leaves it
    res.writeHead(200, { 'content-type': f.type, 'content-length': f.data.length, 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache', ...(f.csp && { 'content-security-policy': f.csp }) }).end(f.data);
  } else if (url.pathname === '/api/local-file/open') {
    // Triggers a local action, so same-origin JSON POST only (a cross-site form cannot set this Origin or content type).
    if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    if (!ORIGINS.has(req.headers.origin ?? '') || req.headers['content-type'] !== 'application/json') return void res.writeHead(403).end();
    if (!openAllowed()) return void res.writeHead(429).end();
    let path = '';
    try { path = String((await body(req)).path ?? ''); } catch { return void res.writeHead(400).end(); }
    const r = await openLocal(path);
    if (r === 'denied') return void res.writeHead(404).end();
    if (r === 'view-only') return void res.writeHead(415).end();
    if (r) res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify(r));
    else { markReportSeen(path); res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); }
  } else if (req.method === 'GET' && url.pathname === '/api/recent') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...recentFolders(), projectNotes: projectNotes(), ...(url.searchParams.has('project') ? { projectNote: projectNotes()[normPath(url.searchParams.get('project')!.trim())] ?? '' } : {}) }));
  } else if (req.method === 'GET' && url.pathname === '/api/boot') {
    // `jarvis restart` polls this after POSTing /api/restart: 503 while a soft restart is still under way (the
    // drain and the handoff window), then the pid of whichever server holds the port: a new one after a
    // handoff, the old one after the restart was aborted (softRestart below). A GET, so the Origin check that
    // guards commands does not apply; the Host check above already limits it to our own address.
    if (restarting) return void res.writeHead(503).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ pid: process.pid }));
  } else if (req.method === 'GET' && url.pathname === '/api/health') {
    // Global (not per workspace) and never persisted: the current state, then each change.
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = () => res.write(`data: ${JSON.stringify(healthNow)}\n\n`);
    send();
    health.on('change', send);
    // No probe here: a probe runs only when the user asks for one (/api/connections/probe).
    req.on('close', () => health.off('change', send));
  } else if (req.method === 'GET' && url.pathname === '/api/agent-log') {
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    const from = Math.max(0, Number(url.searchParams.get('pos')) || 0); // the log position the client already holds; missing, 0 or junk answers the whole log
    const tail = Math.max(0, Number(url.searchParams.get('tail')) || 0) || undefined; // the client's first fetch: only the last `tail` line events of the agent
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(await w.agentLog(url.searchParams.get('id') ?? '', from, tail));
  } else if (req.method === 'GET' && url.pathname === '/api/agent-prompt') {
    // The composed system prompt of one agent, exactly as its last session start sent it (the card's prompt
    // row). Read-only: the captured text of the record, recomposed from the current workspace meta only for
    // agents from before the capture existed; never starts a session, never changes anything.
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    const text = w.agentPrompt(url.searchParams.get('id') ?? '');
    if (text === undefined) return void res.writeHead(404).end(); // an unknown agent id, like the unknown workspace
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ text }));
  } else if (req.method === 'GET' && url.pathname === '/api/report-text') {
    // The full report text behind a chat finish line's unfold: the sender's latest non-notice text event at or before `pos`.
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    const pos = Math.max(0, Number(url.searchParams.get('pos')) || 0); // 0 or junk: unbounded, the sender's latest text event
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ text: await w.reportText(url.searchParams.get('from') ?? '', pos) }));
  } else if (req.method === 'GET' && url.pathname === '/api/events') {
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = (e: object) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const t0 = performance.now(), batch = w.snapshot(); // the state batch: the UI rebuilds the screen from it, no log replay
    const replay = Number(url.searchParams.get('replay')) || 0; // the Telegram bridge: the last N events of the RAM tail, its missed-while-down backfill
    let replayed = 0;
    if (replay) for (const line of w.recent(replay)) { replayed++; res.write(`data: ${line}\n\n`); }
    res.write(`data: ${batch}\n\n`);
    logSnapshot(url.searchParams.get('ws')!, replayed, batch.length, performance.now() - t0);
    send({ type: 'ready' }); // end of the batch: UI animates only events after this
    w.bus.on('event', send);
    const ping = setInterval(() => res.write(': ping\n\n'), 30_000); // clients such as the Telegram bridge (fetch) drop a stream that is silent for 300 s
    req.on('close', () => { w.bus.off('event', send); clearInterval(ping); });
  } else if ((req.method === 'POST' && (commands[url.pathname] || pipelinePost(url.pathname)))
    || (req.method === 'PATCH' && (patches[url.pathname] || cronId(url.pathname)))
    || (req.method === 'DELETE' && cronId(url.pathname))) {
    // Any website can POST to localhost; agents run tools, so only accept our own page.
    if (!ORIGINS.has(req.headers.origin ?? '') || req.headers['content-type'] !== 'application/json') {
      res.writeHead(403).end();
      return;
    }
    // A soft restart is under way: no command starts or changes anything meanwhile, except /api/restart itself,
    // which answers {restarting: true} again as an idempotent no-op (a second `jarvis restart` must not fall back
    // to the destructive stop + start path).
    if (restarting && url.pathname !== '/api/restart') return void res.writeHead(503).end();
    try {
      const route = req.method === 'PATCH'
        ? patches[url.pathname] ?? ((b: any) => ws(b.ws).crons.update(cronId(url.pathname)!, b))
        : req.method === 'DELETE'
          ? (b: any) => ws(b.ws).crons.remove(cronId(url.pathname)!)
          : pipelinePost(url.pathname) ?? commands[url.pathname];
      const out = await route(await body(req, url.pathname.startsWith('/api/pins/') ? MAX_PINS_BODY : undefined));
      if (out === undefined) res.writeHead(204).end();
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    } catch (e) {
      // stderr goes to server.log; never the body, it may hold user content.
      console.error(`${new Date().toISOString()} ${req.method} ${url.pathname}: ${JSON.stringify((e as Error).message)}`);
      if (e instanceof DirtyWorktree) res.writeHead(409, { 'x-can-commit': String(e.canCommit) }).end(e.message);
      else res.writeHead(statusOf(e)).end((e as Error).message);
    }
  } else {
    res.writeHead(404).end();
  }
});

// The pidfile bin/jarvis.mjs reads. The server writes its own pid too: across a soft restart the handoff child and
// the old process write the same value, and a foreground start (npm start) gets a correct file for free.
const PID_FILE = join(DATA_DIR, 'server.pid');
const LOG_FILE = join(DATA_DIR, 'server.log');
const PARENT_PID = process.env.JARVIS_RESTART_PARENT_PID; // set on a handoff child by the old server
const LISTEN_FD = process.env.JARVIS_LISTEN_FD ? Number(process.env.JARVIS_LISTEN_FD) : undefined; // the inherited listening socket of a handoff restart
function onListening() {
  console.log(`jarvis UI: http://127.0.0.1:${PORT}`);
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(PID_FILE, String(process.pid)); } catch {}
  if (PARENT_PID) { try { process.kill(Number(PARENT_PID), 'SIGUSR2'); } catch {} } // ready: the old server may exit
}
function boot() {
  startLagMonitor();
  loadWorkspaces();
  startGuard(() => workspaces.values());
  if (resolveFlag('JARVIS_VOICE').enabled) {
    import('../voice/voice.ts').then((m) => m.initVoice()).then((v) => {
      if (!v) return;
      // Same Origin and content-type checks as every POST (the commands table), level included: it renews the lease. One recording at a time; start returns an id that the other calls must pass.
      Object.assign(commands, {
        '/api/voice/start': async () => ({ id: await v.start() }),
        '/api/voice/stop': async (b: any) => ({ text: await v.stop(b.id) }),
        '/api/voice/cancel': (b: any) => v.cancel(b.id),
        '/api/voice/level': (b: any) => v.level(b.id),
      });
      voice = v;
    }, (e) => console.error(`voice disabled: ${(e as Error).message}`));
  }
  // Telegram bridge: opt-in like voice, on when JARVIS_TELEGRAM is set (shell or the Jarvis env file). It runs as a child process and dies with Jarvis; a failure is one log line.
  if (resolveFlag('JARVIS_TELEGRAM').enabled) startTelegram();
}
// A handoff child boots first and only then takes over the inherited socket, so no request lands on a half-loaded server; a fresh start binds the port first, as before.
if (LISTEN_FD !== undefined) (boot(), server.listen({ fd: LISTEN_FD }, onListening));
else (server.listen(PORT, '127.0.0.1', onListening), boot());

// A stop signal ends the daemons that must not outlive the server (restart_policy kill_on_stop), then every live
// agent session (stopSessions in agents.ts: a bare kill sweep, no status flip, so a restart after the stop
// replays every agent the way it was), before the process exits. Without the sweep the agent CLIs and their
// setsid'd children would orphan, the exact double-run risk the stop path itself closed.
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => { logLine(`received ${sig}, stopping the runners and the agent sessions`); void stopRunners().catch(() => {}).then(() => stopSessions()).catch(() => {}).finally(() => process.exit(0)); });

// Soft restart: let the running agent turns end (bounded by JARVIS_RESTART_GRACE_S, default 30 s, 0 cuts at once),
// then cut what is left with an interrupt (cutTurns in agents.ts), stop the runners exactly as a stop signal does,
// and hand the listening socket to a new server process. Zero port downtime: this process keeps serving until the
// new one is up; if it never comes up, the restart is aborted and this one keeps serving.
let restarting = false;
async function softRestart(): Promise<void> {
  if (restarting) return;
  restarting = true;
  try {
    const asked = Number(process.env.JARVIS_RESTART_GRACE_S ?? 30);
    const graceS = Number.isFinite(asked) && asked >= 0 ? asked : 30; // a bad value gets the default; 0 = no drain, cut at once
    await Promise.all([...workspaces.values()].map((w) => w.cutTurns(graceS * 1000)));
    await stopRunners().catch(() => {});
    if (Object.values(limitsFromEnv()).some(Boolean)) logLine('restart: JARVIS_LIMIT_* resource limits do not carry over a handoff restart (the systemd scope is not re-applied)');
    rotateLog(LOG_FILE); // a new log file, as on start; this process keeps writing the renamed one until it exits
    const out = openSync(LOG_FILE, 'a');
    const fd = (server as any)._handle?.fd; // the raw listening socket, passed to the child as an inherited fd
    if (typeof fd !== 'number') throw new Error('cannot find the listening socket fd');
    const ready = new Promise<boolean>((done) => {
      const timer = setTimeout(() => done(false), 10_000).unref();
      process.once('SIGUSR2', () => { clearTimeout(timer); done(true); }); // the child signals once it is up (onListening)
    });
    // A handoff child inherits this process's environment, not the user's shell: without the drop below, any
    // JARVIS_* value set in the shell of the original start (a debug flag, a latency threshold, a feature
    // switch) would ride every restart, and JARVIS_DEBUG_LOGS kept the UI's forced-on debug view exactly this
    // way, with no restart able to end it. So the child starts with every JARVIS_* dropped and re-reads the
    // env file, the single source of truth for anything meant to persist past one start. Only the handoff
    // mechanism carries: JARVIS_ENV_FILE, so the child reads the same env file the parent did (the socket fd
    // and the parent pid are set fresh below). Non-JARVIS_* variables (PATH, HOME, XDG_*) inherit as before.
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JARVIS_') || k === 'JARVIS_ENV_FILE'));
    const shellOnly = Object.keys(process.env).filter((k) => k.startsWith('JARVIS_') && !['JARVIS_ENV_FILE', 'JARVIS_LISTEN_FD', 'JARVIS_RESTART_PARENT_PID'].includes(k));
    if (shellOnly.length) logLine(`restart: the JARVIS_* shell variables of the old start do not carry over: ${shellOnly.join(', ')}`);
    const child = spawn(process.execPath, [join(import.meta.dirname, 'server.ts')], {
      cwd: join(import.meta.dirname, '..', '..'),
      stdio: ['ignore', out, out, fd], // fd 3 of the child: the inherited listening socket
      env: { ...childEnv, JARVIS_LISTEN_FD: '3', JARVIS_RESTART_PARENT_PID: String(process.pid) },
    });
    if (!(await ready)) {
      try { child.kill('SIGKILL'); } catch {}
      throw new Error('the new server did not come up');
    }
    try { writeFileSync(PID_FILE, String(child.pid)); } catch {}
    server.close(); // stop accepting: every new connection lands on the new server
    await new Promise((r) => setTimeout(r, 100)); // let the requests this server already accepted finish
    process.exit(0);
  } catch (e) {
    restarting = false; // keep serving: the port never goes unserved by choice
    // The runner stop and the log rotation already ran: the old server serves on with its kill_on_stop daemons
    // dead (the supervisor restarts them on its next tick) and keeps writing the rotated (renamed) log file.
    logLine(`restart aborted, keeping the old server: ${(e as Error).message} (the kill_on_stop daemons are already stopped and server.log was already rotated)`);
  }
}

