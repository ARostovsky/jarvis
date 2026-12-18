// Web UI server: SSE stream of bus events + JSON POST commands. Loopback only.
import './local-env.ts';
import { resolveFlag } from './env-flag.ts';
import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { localFile, openLocal, openAllowed, resolveRelative } from './local-file.ts';
import { listPins, addPin, updatePin, deletePin, reorderPins } from '../agents/pins.ts';
import { listConnections, createConnection, updateConnection, setDefaultConnection, testConnection } from '../agents/connections.ts';
import { logLine, logSlow, slowRequestMs, startLagMonitor } from './perf.ts';
import { startGuard } from './tmpguard.ts';
import { startTelegram } from '../telegram/telegram-autostart.ts';
import { createIntent } from './create-intent.ts';
import { initRunnersConfig } from '../runners/runners-config.ts';
import { initCollectorConfig } from '../metric-collectors/metric-collectors-config.ts';
import { initPipelinesConfig } from '../pipeline/pipelines-config.ts';
import { health, current as healthNow, maybeProbe } from './health.ts';
import { SETTINGS_MODEL, COST_CEILING_USD, workspaces, stopRunners, loadWorkspaces, addWorkspace, renameWorkspace, reorderWorkspaces, setWorkspaceNotes, setWorkspaceConnection, setWorkspaceCeiling, removeConnection, changingConnections, archiveWorkspace, archivePreview, restoreWorkspace, listRunnerSources, listRunnerSourceFiles, getRunnerSourceDetails, getRunnerSourceScreenshot, approveRunnerSource, rejectRunnerSource, setWorkspaceRunnerSources, setRunnerSourceSettings, setRunnerPollS, listRunnerRuns, runnerRunLog, listMetricCollectors, listMetricCollectorFiles, getMetricCollectorDetails, getMetricCollectorScreenshot, metricCollectorMetrics, approveMetricCollector, rejectMetricCollector, setWorkspaceMetricCollectors, setMetricCollectorSettings, getMetricsUi, setMetricsUi, listRunners, cancelRunner, pipelineOverview, pipelineStart, pipelinePause, setPipelineSpecSettings, pipelineResume, pipelineSetPool, pipelinePoolAuto, pipelineResolve, pipelineNext, normPath, listArchived, recentFolders, projectNotes, archivedInfo, deleteArchived, askHaiku, DirtyWorktree, ARBITER_MODEL, type Workspace, type AskReply } from '../agents/agents.ts';

initRunnersConfig(); // a must-have fault in runners.json ends the process here, before the server listens
initCollectorConfig(); // the same for a must-have fault in metric-collectors.json
initPipelinesConfig(); // the same for a must-have fault in pipelines.json
const PORT = Number(process.env.PORT ?? 7777);
const ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
// GETs that read local data (files, screenshots): a foreign page can embed them as <img>/<iframe> and learn from onload/size what exists. Only our own page may read them.
function ownPage(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin' || site === 'none';
  const from = req.headers.origin ?? req.headers.referer; // no fetch metadata (old clients, tests): a sent Origin/Referer must be ours
  return !from || ORIGINS.has(from.replace(/^(https?:\/\/[^/]+).*$/, '$1'));
}
// Voice input is opt-in: voice.ts is not even loaded unless JARVIS_VOICE is on. The /voice routes and `voice` in /workspaces appear once its preflight passed (after listen, so a slow preflight never delays the start).
let voice: { maxS: number } | undefined;
const PUBLIC = resolve(import.meta.dirname, '..', '..', 'public');
const ASSET_TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
// The UI is static: index.html at `/`, modules under /js/ and styles under /css/. A strict name pattern (no `%`, no `..`, no dot-segments) and a check that the resolved file lies in public/ keep it from serving anything else; a directory or an unknown path is a plain 404, never index.html.
function asset(pathname: string): { file: string; type: string; etag: string } | undefined {
  if (pathname !== '/' && !/^\/(js|css)\/[\w-]+(\/[\w-]+)*\.(js|css|svg|json)$/.test(pathname)) return undefined;
  const file = resolve(PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1));
  if (!file.startsWith(PUBLIC + sep)) return undefined;
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) return undefined;
  return { file, type: ASSET_TYPES[extname(file)], etag: `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"` };
}

const MAX_PINS_BODY = 1_000_000; // characters; only /pins/* is capped, /send and /say carry pasted text of any size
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
  '/workspaces': (b) => addWorkspace(String(b.name || 'Untitled'), b.project ? String(b.project) : undefined, { model: b.model || undefined, effort: b.effort || undefined }, b.notes ? String(b.notes) : undefined, undefined, b.connectionId ? String(b.connectionId) : undefined, b.ceiling).meta,
  // For the Telegram bridge: is this text a request to create a workspace, and with what. The answer is only data; the bridge checks it and calls /workspaces.
  '/intent/create': (b) => createIntent(String(b.text ?? ''), askHaiku),
  '/workspaces/rename': (b) => renameWorkspace(String(b.ws), String(b.name ?? '')),
  '/workspaces/reorder': (b) => reorderWorkspaces(Array.isArray(b.ids) ? b.ids.map(String) : []),
  '/workspaces/notes': (b) => setWorkspaceNotes(String(b.ws), b.notes ? String(b.notes) : undefined),
  '/workspaces/ceiling': (b) => setWorkspaceCeiling(String(b.ws), b.ceiling),
  '/workspaces/connection': (b) => setWorkspaceConnection(String(b.ws), b.connectionId ? String(b.connectionId) : undefined),
  '/connections/create': (b) => createConnection(b),
  '/connections/update': (b) => changingConnections(() => updateConnection(String(b.id), b)),
  '/connections/delete': (b) => removeConnection(String(b.id)),
  '/connections/default': (b) => changingConnections(() => setDefaultConnection(b.id ? String(b.id) : null)),
  '/connections/test': (b) => testConnection(b),
  '/pins/add': (b) => addPin(pinScope(b.ws), b),
  '/pins/update': (b) => updatePin(pinScope(b.ws), String(b.id), b),
  '/pins/delete': (b) => deletePin(pinScope(b.ws), String(b.id)),
  '/pins/reorder': (b) => reorderPins(pinScope(b.ws), Array.isArray(b.ids) ? b.ids.map(String) : [], b.sides && typeof b.sides === 'object' ? b.sides : {}),
  '/workspaces/archive': (b) => archiveWorkspace(String(b.ws), b.commit === true),
  '/workspaces/archive/preview': (b) => archivePreview(String(b.ws)),
  '/workspaces/restore': (b) => restoreWorkspace(String(b.id)),
  '/workspaces/archived/info': (b) => archivedInfo(String(b.id)),
  '/workspaces/archived/delete': (b) => deleteArchived(String(b.id), String(b.name ?? '')),
  // Relative chat paths to absolute ones (null = no match), for the links; the policy is the one of /local-file. At most 50 per call.
  '/local-file/resolve': (b) => { const bases = ws(b.ws).fileBases(); return Object.fromEntries((Array.isArray(b.paths) ? b.paths.slice(0, 50) : []).map((p: unknown) => [String(p), resolveRelative(String(p), bases) ?? null])); },
  '/say': (b) => ws(b.ws).tellArbiter(String(b.text)),
  '/answer': (b) => ws(b.ws).answerAsk(String(b.reqId), Boolean(b.allow), replyOf(b)),
  '/send': (b) => ws(b.ws).sendToAgent(String(b.id), String(b.text), 'user'),
  '/stop': (b) => ws(b.ws).stopAgent(String(b.id)),
  '/compact': (b) => ws(b.ws).compactAgent(String(b.id)),
  '/reset': (b) => ws(b.ws).resetArbiterNow(),
  '/stopall': (b) => ws(b.ws).stopAll(),
  '/config': (b) => ws(b.ws).configure(String(b.id), { model: b.model ? String(b.model) : undefined, effort: b.effort || undefined }),
  '/delete': (b) => ws(b.ws).deleteAgent(String(b.id), b.dirty === 'commit' || b.dirty === 'discard' ? b.dirty : undefined),
  '/api/runner-sources/approve': (b) => approveRunnerSource(String(b.name), String(b.hash)),
  '/api/runner-sources/reject': (b) => rejectRunnerSource(String(b.name), String(b.hash), b.reason ? String(b.reason) : undefined),
  '/api/metric-collectors/approve': (b) => approveMetricCollector(String(b.name), String(b.hash)),
  '/api/metric-collectors/reject': (b) => rejectMetricCollector(String(b.name), String(b.hash), b.reason ? String(b.reason) : undefined),
  '/api/runners/cancel': (b) => cancelRunner(b.ws, b.source, b.runnerId),
  '/panels/action': ({ ws: id, panelId, action, ...args }) => {
    const p = String(panelId);
    // The pipeline panel's controls live under /api/pipelines now; a stale UI gets a loud 404, not a silent no-op.
    if (p.startsWith('pipeline:')) throw Object.assign(new Error(`pipeline actions moved to /api/pipelines (panel ${p})`), { status: 404 });
    return ws(id).panels.runAction(p, String(action), args);
  },
  '/board': (b) => void ws(b.ws).postNote('user', Array.isArray(b.to) ? b.to.map(String) : ['all'], String(b.text)),
};

// Same checks as `commands`, for PATCH.
const patches: Record<string, (b: any) => unknown | Promise<unknown>> = {
  '/api/runner-sources/enabled': (b) => setWorkspaceRunnerSources(String(b.ws), b.runnerSources),
  '/api/runner-sources/settings': (b) => setRunnerSourceSettings(b),
  '/api/metric-collectors/enabled': (b) => setWorkspaceMetricCollectors(String(b.ws), b.metricCollectors),
  '/api/metric-collectors/settings': (b) => setMetricCollectorSettings(b),
  '/api/metric-collectors/ui': (b) => setMetricsUi(String(b.ws), b.ui),
  '/api/runners': (b) => setRunnerPollS(b.ws, b.runnerId, b.pollS),
  '/api/pipelines/settings': (b) => setPipelineSpecSettings(b),
};

// The pipeline panel's controls, moved here from /panels/action. The pid rides in the path; the workspace id in the body. The spec file reloads on its own (drift tick), so no reload route exists.
function pipelinePost(pathname: string): ((b: any) => unknown) | undefined {
  if (pathname === '/api/pipelines/start') return (b) => pipelineStart(b.ws, b.spec);
  const m = /^\/api\/pipelines\/([^/]+)\/(pause|resume|pool|resolve|next)$/.exec(pathname);
  if (!m) return undefined;
  const [, pid, action] = m;
  if (action === 'pause') return (b) => pipelinePause(b.ws, pid, b.reason);
  if (action === 'resume') return (b) => pipelineResume(b.ws, pid);
  if (action === 'pool') return (b) => (b.auto ? pipelinePoolAuto(b.ws, pid) : pipelineSetPool(b.ws, pid, b.value));
  if (action === 'resolve') return (b) => pipelineResolve(b.ws, pid, b);
  return (b) => pipelineNext(b.ws, pid);
}

// Voice errors carry their own status (409 busy, 500 no pw-record); anything else is a 400.
const statusOf = (e: unknown) => { const s = (e as any)?.status; return Number.isInteger(s) && s >= 400 && s < 600 ? s : 400; };

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  // DNS rebinding: a foreign site resolved to 127.0.0.1 sends its own name as Host, and could otherwise read /workspaces and /events.
  if (!ORIGINS.has(`http://${req.headers.host}`)) return void res.writeHead(403).end();
  // Slow-request log: method, path (no query, no body) and status; the long-lived streams are not requests in this sense.
  if (url.pathname !== '/events' && url.pathname !== '/health') {
    const t0 = performance.now();
    res.on('close', () => logSlow(`request ${req.method} ${url.pathname} ${res.statusCode}`, undefined, performance.now() - t0, res.writableFinished, slowRequestMs()));
  }
  const page = req.method === 'GET' ? asset(url.pathname) : undefined;
  if (page) {
    // no-cache + ETag: the browser revalidates on every load and gets a 304 while the file is unchanged.
    const headers = { 'content-type': `${page.type}; charset=utf-8`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', etag: page.etag };
    if (req.headers['if-none-match'] === page.etag) res.writeHead(304, headers).end();
    else res.writeHead(200, headers).end(readFileSync(page.file));
  } else if (req.method === 'GET' && url.pathname === '/workspaces') {
    const body = { workspaces: [...workspaces.values()].map((w) => w.summary()), archived: listArchived(), settingsModel: SETTINGS_MODEL, voice: !!voice, voiceAutosend: process.env.JARVIS_VOICE_AUTOSEND !== '0', voiceMaxS: voice?.maxS, arbiterModel: ARBITER_MODEL, ceilingDefault: COST_CEILING_USD };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  } else if (req.method === 'GET' && url.pathname === '/connections') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(listConnections()));
  } else if (req.method === 'GET' && url.pathname === '/pins') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    try { const body = JSON.stringify(listPins(pinScope(url.searchParams.get('ws')))); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body); }
    catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/panels') {
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    w.refreshOpenItems(); // re-read the file: the watcher may lag
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(w.panels.panels()));
  } else if (req.method === 'GET' && (url.pathname === '/api/runner-sources' || url.pathname === '/api/runner-sources/files' || url.pathname === '/api/runner-sources/details')) {
    try {
      const out = url.pathname === '/api/runner-sources' ? listRunnerSources() : url.pathname === '/api/runner-sources/details' ? getRunnerSourceDetails(url.searchParams.get('name') ?? '') : listRunnerSourceFiles(url.searchParams.get('name') ?? '', url.searchParams.get('hash') ?? '');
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
  } else if (req.method === 'GET' && (url.pathname === '/api/metric-collectors' || url.pathname === '/api/metric-collectors/files' || url.pathname === '/api/metric-collectors/details' || url.pathname === '/api/metric-collectors/metrics')) {
    try {
      const out = url.pathname === '/api/metric-collectors' ? listMetricCollectors(url.searchParams.get('ws') ?? '') : url.pathname === '/api/metric-collectors/details' ? getMetricCollectorDetails(url.searchParams.get('name') ?? '') : url.pathname === '/api/metric-collectors/metrics' ? metricCollectorMetrics(url.searchParams.get('name') ?? '') : listMetricCollectorFiles(url.searchParams.get('name') ?? '', url.searchParams.get('hash') ?? '');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    } catch (e) { res.writeHead(statusOf(e)).end((e as Error).message); }
  } else if (req.method === 'GET' && url.pathname === '/api/metric-collectors/ui') {
    // The layout of the workspace, seeded at its first open (see metric-collectors-ui.ts).
    try { const out = JSON.stringify(getMetricsUi(url.searchParams.get('ws') ?? '')); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(out); }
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
  } else if (req.method === 'GET' && url.pathname === '/local-file') {
    if (!ownPage(req)) return void res.writeHead(404).end();
    const f = localFile(url.searchParams.get('path') ?? '');
    if (!f) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': f.type, 'content-length': f.data.length, 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache', ...(f.csp && { 'content-security-policy': f.csp }) }).end(f.data);
  } else if (url.pathname === '/local-file/open') {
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
    else res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  } else if (req.method === 'GET' && url.pathname === '/recent') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...recentFolders(), projectNotes: projectNotes(), ...(url.searchParams.has('project') ? { projectNote: projectNotes()[normPath(url.searchParams.get('project')!.trim())] ?? '' } : {}) }));
  } else if (req.method === 'GET' && url.pathname === '/health') {
    // Global (not per workspace) and never persisted: the current state, then each change.
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = () => res.write(`data: ${JSON.stringify(healthNow)}\n\n`);
    send();
    health.on('change', send);
    maybeProbe(); // a client appeared: probe now if nothing ran lately, not at the next poll
    req.on('close', () => health.off('change', send));
  } else if (req.method === 'GET' && url.pathname === '/agent-log') {
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(w.agentLog(url.searchParams.get('id') ?? ''));
  } else if (req.method === 'GET' && url.pathname === '/events') {
    const w = workspaces.get(url.searchParams.get('ws') ?? '');
    if (!w) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = (e: object) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const t0 = performance.now(), lines = w.snapshot();
    let bytes = 0;
    for (const line of lines) { bytes += line.length; res.write(`data: ${line}\n\n`); }
    logSnapshot(url.searchParams.get('ws')!, lines.length, bytes, performance.now() - t0);
    send({ type: 'ready' }); // end of replay: UI animates only events after this
    w.bus.on('event', send);
    const ping = setInterval(() => res.write(': ping\n\n'), 30_000); // clients such as the Telegram bridge (fetch) drop a stream that is silent for 300 s
    req.on('close', () => { w.bus.off('event', send); clearInterval(ping); });
  } else if ((req.method === 'POST' && (commands[url.pathname] || pipelinePost(url.pathname))) || (req.method === 'PATCH' && patches[url.pathname])) {
    // Any website can POST to localhost; agents run tools, so only accept our own page.
    if (!ORIGINS.has(req.headers.origin ?? '') || req.headers['content-type'] !== 'application/json') {
      res.writeHead(403).end();
      return;
    }
    try {
      const route = req.method === 'PATCH' ? patches[url.pathname] : pipelinePost(url.pathname) ?? commands[url.pathname];
      const out = await route(await body(req, url.pathname.startsWith('/pins/') ? MAX_PINS_BODY : undefined));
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
}).listen(PORT, '127.0.0.1', () => console.log(`jarvis UI: http://127.0.0.1:${PORT}`));

// A stop signal ends the daemons that must not outlive the server (restart_policy kill_on_stop) before the process exits.
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => { void stopRunners().catch(() => {}).finally(() => process.exit(0)); });

startLagMonitor();
loadWorkspaces();
startGuard(() => workspaces.values());
if (resolveFlag('JARVIS_VOICE', 'cpu').enabled) {
  import('../voice/voice.ts').then((m) => m.initVoice()).then((v) => {
    if (!v) return;
    // Same Origin and content-type checks as every POST (the commands table), level included: it renews the lease. One recording at a time; start returns an id that the other calls must pass.
    Object.assign(commands, {
      '/voice/start': async () => ({ id: await v.start() }),
      '/voice/stop': async (b: any) => ({ text: await v.stop(b.id) }),
      '/voice/cancel': (b: any) => v.cancel(b.id),
      '/voice/level': (b: any) => v.level(b.id),
    });
    voice = v;
  }, (e) => console.error(`voice disabled: ${(e as Error).message}`));
}
// Telegram bridge: opt-in like voice, on when JARVIS_TELEGRAM is set (shell or the Jarvis env file). It runs as a child process and dies with Jarvis; a failure is one log line.
if (resolveFlag('JARVIS_TELEGRAM').enabled) startTelegram();
