// Seeded scenes for the docs shots: the whole story of a workspace is written into its archived event log
// and restored, so the chat shows human messages, the agent ids are clean hand-picked names and the costs are
// plausible - a live scripted turn would print the fake-SDK script (spawn JSON, sleep, say) as the user's own
// message, which is exactly what the chat of a docs picture must never show. The event shapes are the ones
// the server writes (see the restore loop in src/agents/agents.ts). Not part of `npm run e2e`.
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { expect, ORIGIN, post, tmp, DATA, metricsUiOff, type Page } from '../../../e2e/helpers.ts';

export type Ev = Record<string, unknown>;
// The models of the docs world, public names by the user's own word. The desk squad runs on the plain
// built-in Anthropic login: the arbiter on Sonnet 5.6 at medium (the product's own default), the smart
// agents, the pipeline manifest writers among them, on Opus 5.6 at high, everything else on the
// reasonable cheap pair, Haiku 5.5 for the mechanical roles and Sonnet 5.6 again where hard reasoning
// is read-only (the login catalog below carries all three with prices, so the priced specs' turns cost
// cents). The models under benchmark never sit in a squad: the Meridian pair runs on the benchmark
// gateway the lanes drive, and no squad member names it.
export const MODEL = 'claude-sonnet-5-6'; // the workhorse: the docs agents, the reviewers, and the arbiter's own default
export const OPUS = 'claude-opus-5-6'; // the smart agents: the manifest writers, hard planning
export const HAIKU = 'claude-haiku-5-5'; // the cheap mechanical turns: searchers, git housekeeping, report skeletons
export const MERIDIAN = 'meridian-4.2'; // the free specs' own class: the stripped gateway costs nothing, their turns show $0.000
export const GLM = MERIDIAN; // compatibility alias of the old family name: the importer specs still pass it, drop it when they move
const AIR = 'meridian-4.2-air'; // the gateway's unpriced small sibling: the free searcher role of even the priced squads

// The model catalog of the built-in Anthropic login (the `login` record of connections.json): the ids a
// role under no connection may name, with the labels the node subtitles and the chat header show and
// the prices behind the cent costs of the priced specs.
export const LOGIN = { models: [
  { id: MODEL, label: 'Sonnet 5.6', capabilities: { vision: true, websearch: true }, contextWindow: 200000, pricing: { inputUsdPerMtok: 3, outputUsdPerMtok: 15 } },
  { id: OPUS, label: 'Opus 5.6', capabilities: { vision: true, websearch: true }, contextWindow: 200000, pricing: { inputUsdPerMtok: 15, outputUsdPerMtok: 75 } },
  { id: HAIKU, label: 'Haiku 5.5', capabilities: { vision: true, websearch: true }, contextWindow: 200000, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 5 } },
] };

// The benchmark gateway every docs server runs on: the Meridian endpoint the benchmark lanes drive and
// spend through, never a squad member's own endpoint. The gateway is a dead endpoint - the fake SDK
// stands in for every real session - and the free specs' via lines and squad summaries name 'Benchmark
// gateway'. One gateway serves the priced class (the Meridian pair with their pricing blocks) and the free class
// (seedDocsGateway strips the pricing, every model costs $0.000), so a mixed squad is one story in
// either class.
export const DOCS_GATEWAY = {
  id: 'docs-gw', name: 'Benchmark gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-docs-0123456789', harness: 'claude-code',
  models: [
    { id: 'meridian-4.2', label: 'Meridian 4.2', capabilities: { vision: true }, contextWindow: 200000, pricing: { inputUsdPerMtok: 0.6, outputUsdPerMtok: 2.2 } },
    { id: 'meridian-3.9', label: 'Meridian 3.9', capabilities: { vision: true }, contextWindow: 200000, pricing: { inputUsdPerMtok: 0.5, outputUsdPerMtok: 1.9 } },
    // The free class, the way the live UI knows it: a model without a pricing block costs nothing, its spend stays $0.
    { id: AIR, capabilities: { vision: false }, contextWindow: 128000 },
  ],
  effortMap: { low: 'low', medium: 'high', high: 'max' },
};
const onGw = (m: object) => ({ ...m, connection: DOCS_GATEWAY.id });
// The squad of a docs server, the cast the showcase tells: the arbiter on Sonnet 5.6 at medium (the
// product's own default), the manifest-writer class (the planner role) on Opus 5.6 at high, the
// mechanical roles on Haiku 5.5, the read-only reasoning roles back on Sonnet 5.6. `free` moves every
// reasoning member onto the gateway's Meridian flagship and the searcher onto its unpriced sibling (the
// class the free specs' $0.000 chats tell); the priced class keeps the desk on the plain Anthropic
// login, the way a real default setup reads.
export const docsSquad = (free: boolean) => {
  const cheap = free ? MERIDIAN : MODEL, smart = free ? MERIDIAN : OPUS, tiny = free ? MERIDIAN : HAIKU;
  const own = (m: object) => (free ? onGw(m) : m); // the free class lives on the gateway, the priced desk on the login
  return {
    id: 'default', name: 'Default squad', costCeilingUsd: 50, limits: { maxTurns: 500, maxBudgetUsd: 10 },
    arbiter: own({ model: cheap, effort: 'medium' }),
    roles: [
      free ? onGw({ id: 'searcher', description: 'Mechanical tasks, lookups and quick checks.', model: AIR, effort: 'low', base: 'searcher' }) : own({ id: 'searcher', description: 'Mechanical tasks, lookups and quick checks.', model: HAIKU, effort: 'low', base: 'searcher' }),
      own({ id: 'coder', description: 'Writes and edits code.', model: cheap, effort: 'medium', base: 'coder' }),
      own({ id: 'reviewer', description: 'Hard reasoning and code review.', model: cheap, effort: 'high', base: 'reviewer', prompt: 'You are a read-only reviewer. Change no code. Review only the area your task names.\n\nReport one finding per item: file:line, problem, fix. Then give your verdict.' }),
      own({ id: 'vision', description: 'Reads screenshots and other images.', model: tiny, effort: 'high', base: 'vision' }),
      own({ id: 'planner', description: 'Plans work and writes the pipeline manifests: the specs, the runner sources, the collectors.', model: smart, effort: 'high', base: 'planner' }),
      own({ id: 'advisor', description: 'Independent read-only second opinion before a hard decision.', model: cheap, effort: 'high', base: 'reviewer' }),
    ],
    logists: [
      own({ id: 'git-ops', description: 'Git housekeeping: merges, rebases, branch and worktree cleanups.', model: tiny, effort: 'low', scope: 'workspace', prompt: 'You are the git-ops agent: git housekeeping only. You merge, squash, rebase, clean up branches and worktrees, and check repo state. You write no feature code.\n\nRules:\n- Follow the project\'s own git rules from its notes and CLAUDE.md. They decide branching, merge style and commit messages.\n- Never push without the user\'s explicit word.\n- Before you rewrite history, create a backup branch at the current tip.\n- Never delete your own worktree.\n- State only facts from checks you ran in this task. Say what you did not check.' }),
      own({ id: 'counsel', description: 'Independent second opinion on hard decisions: problem, options and constraints in, a concise verdict out.', model: cheap, effort: 'high', scope: 'server', mode: 'fresh', prompt: 'You are the counsel agent: an independent second opinion on hard decisions. You are read-only: inspect files and repo state, change nothing.\n\nRules:\n- Answer in one turn, with no questions back to the caller.\n- Keep the answer to about 150 words.\n- Treat every request as an independent, fresh question: rely on nothing from earlier requests.\n- End with a clear verdict: one line that says what to do.' }),
      own({ id: 'browser', description: 'Holds the shared playwright browser for every workspace.', model: tiny, effort: 'low', scope: 'server', tools: ['playwright'] }),
    ],
  };
};
const DOCS_SQUADS_CONFIG = (free: boolean) => ({
  version: 1, defaultSquadId: 'default',
  mcpServers: { playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--isolated', '--headless'] } },
  squads: [docsSquad(free)],
});
// Writes the gateway into <configHome>/jarvis/connections.json and the squad into <dataHome>/jarvis/
// squads.json. Both stores re-read their file at every call, so this works before the server boots and
// while it runs alike; call it once per spec of a shared server, it is idempotent.
export function seedDocsGateway(dataHome: string, configHome: string, free = false) {
  const cfg = join(configHome, 'jarvis');
  mkdirSync(cfg, { recursive: true });
  const conn = join(cfg, 'connections.json');
  // `free` strips the pricing blocks: every model of the gateway becomes the free class, so the chats of
  // that spec show `done . $0.000` lines - the paid specs keep the priced models and their cent costs.
  // The login record is always the desk's own catalog (a non-empty record also stops the boot's
  // auto-adopt seed, so the labels and prices below are the ones the subtitles and costs read).
  const gw = free ? { ...DOCS_GATEWAY, models: DOCS_GATEWAY.models.map(({ pricing: _p, ...m }) => m) } : DOCS_GATEWAY;
  writeFileSync(conn, JSON.stringify({ version: 1, connections: [gw], login: LOGIN }, null, 2));
  chmodSync(conn, 0o600);
  const data = join(dataHome, 'jarvis');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'squads.json'), JSON.stringify(DOCS_SQUADS_CONFIG(free), null, 2));
  return gw;
}

// Creates a workspace, seeds its log and restores it. Events without their own `at` get one, half an hour
// old, one beat every 1.5 s; an explicit `at` wins (the fold scene needs its long-idle timestamps), and
// `freshMs` moves the whole default beat window (the menu scene: a fresh agent still sits on the ring,
// not behind the gray pool handle its 30-minute idle self would hide behind).
export async function seedWs(page: Page, name: string, events: Ev[], o: { url?: string; data?: string; freshMs?: number } = {}): Promise<string> {
  const url = o.url ?? ORIGIN;
  const r = await page.request.post(`${url}/api/workspaces`, { headers: { origin: url }, data: { name } });
  expect(r.ok(), await r.text()).toBe(true);
  const ws: string = (await r.json()).id;
  // The Metrics panel ships on for every workspace; a docs chat scene is about the chat, so it goes off in
  // the workspace's own layout, the way a user switches it. The one shot that wants it (metrics-tiles.png, the
  // gateway tiles are its subject) turns it back on with metricsUiOn after seeding its collector.
  await metricsUiOff(page, ws, o.url ? { url: o.url } : {});
  if (events.length) await seedWsHistory(ws, events, o);
  return ws;
}

// The seeding half of seedWs on its own: appends the events to the workspace's archived log and restores
// it. For a workspace the spec itself created (the telegram topics exist before any history does).
export async function seedWsHistory(ws: string, events: Ev[], o: { url?: string; data?: string; freshMs?: number } = {}) {
  const url = o.url ?? ORIGIN, data = o.data ?? DATA;
  const send = (path: string, body: object) => fetch(`${url}${path}`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => { expect(r.ok, await r.text()).toBe(true); return r; });
  await send('/api/workspaces/archive', { ws });
  const start = Date.now() - (o.freshMs ?? 30 * 60_000);
  appendFileSync(join(data, 'archive', ws, 'events.jsonl'), events.map((e, i) => JSON.stringify({ at: start + i * 1500, ...e })).join('\n') + '\n');
  // A live turn on a seeded session resumes the fake SDK from the total saved for its id (fake-sdk.ts),
  // so the spend of the seeded turns carries into the live done lines instead of restarting at $0, and
  // reports the model the seed named for it (fake-sdk-model-<id>), so a resumed session keeps its scene's
  // model class instead of the server-wide default.
  const lastCost = new Map<string, number>();
  for (const e of events) {
    const ev = e as any;
    if (ev.type === 'result' && ev.agentId) lastCost.set(ev.agentId, ev.costUsd ?? 0);
    if (ev.type === 'session' && ev.sessionId) {
      if (ev.model) writeFileSync(join(dirname(data), `fake-sdk-model-${ev.sessionId}`), String(ev.model));
      if (lastCost.has(ev.agentId)) writeFileSync(join(dirname(data), `fake-sdk-total-${ev.sessionId}`), String(lastCost.get(ev.agentId)));
    }
  }
  await send('/api/workspaces/restore', { id: ws });
}

// A spawned agent: id and name are the same clean word, the record carries what the node shows.
export const spawned = (id: string, task: string, o: { parent?: string; lead?: boolean; text?: string; cost?: number; at?: number; model?: string; effort?: string } = {}): Ev => ({
  type: 'spawned',
  ...(o.at !== undefined ? { at: o.at } : {}),
  agent: { id, name: id, task, cwd: tmp('seed'), status: 'idle', lastText: o.text ?? '', costUsd: o.cost ?? 0, parentId: o.parent ?? 'arbiter', model: o.model ?? MODEL, effort: o.effort ?? 'high', lead: o.lead ?? false },
});

export const user = (text: string): Ev => ({ type: 'routed', from: 'user', to: 'arbiter', text });
// A session event, so a seeded chat's action bar carries its real buttons: COMPACT for the open idle agent,
// RESET too on the arbiter. The server only sets sessionId from this event (the restore loop in
// src/agents/agents.ts), and it renders no chat line, so the pane's layout does not move. The id is a fixed
// uuid per agent name and model (no randomness), and `connection` names the live connection KEY
// (`${id}|${baseUrl}`, connectionKey in src/agents/connections.ts): the restore drops a seeded session
// whose connection does not match the key, and only a resumed session reads the fake SDK's per-session
// files (the model, the total, the demo's reply) - a bare id would silently start every live turn fresh.
// `model` names the class the scene runs in: seedWsHistory writes it next to the total file, so a
// live turn that resumes the session reports that model (the node subtitle and the chat header), never the
// server-wide default - the free specs pass MERIDIAN, the paid ones keep the MODEL default.
export const session = (agentId: string, model: string = MODEL): Ev => {
  const h = createHash('sha256').update(`docs-shot:${agentId}:${model}`).digest('hex');
  // The key of the model's own endpoint: the Meridian family runs on the gateway, every other model (the
  // Anthropic-class desk ones) on the plain built-in login, whose key is the empty string.
  const connection = model.startsWith('meridian-') ? `${DOCS_GATEWAY.id}|${DOCS_GATEWAY.baseUrl}` : '';
  return { type: 'session', agentId, sessionId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`, connection, model };
};
// The id a session() event carries, so a spec can retarget the fake's total for it: the file the resumed
// session starts from, so a live turn's done line tells its own cost instead of the seeded last one.
export const sessionIdOf = (agentId: string, model: string = MODEL) => {
  const h = createHash('sha256').update(`docs-shot:${agentId}:${model}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};
export const said = (agentId: string, text: string): Ev => ({ type: 'text', agentId, text });
// A hand-written draft folder for a proposal: a manifest and program files that read like a real offer,
// none of the e2e fixture vocabulary, so an approval card and a review viewer show no test plumbing. The
// folder is only ever proposed, never installed or run.
export function draftFolder(name: string, files: Record<string, string>): string {
  const dir = join(tmp('drafts'), name);
  mkdirSync(dir, { recursive: true });
  for (const [n, c] of Object.entries(files)) writeFileSync(join(dir, n), c);
  return dir;
}
// A tool call of an agent's log and its matching done: the call renders as `→ <name> <input>` with a dur
// span beside it, the done re-labels that span in place with the wall time (` · 28.4 s`, public/js/log.js).
// Seed them in pairs: a tool without its done reads ` · (interrupted)` after the restore, there is no
// seeded in-progress label (only a live running call shows one).
export const tool = (agentId: string, name: string, input: object, toolUseId: string): Ev => ({ type: 'tool', agentId, name, input, toolUseId });
export const toolDone = (agentId: string, toolUseId: string, ms: number): Ev => ({ type: 'tool_done', agentId, toolUseId, ms });
// The notice the server writes when an agent's turn ends, with its last line: what makes the arbiter chat tell the story.
export const finished = (id: string, text: string): Ev => ({ type: 'routed', from: id, to: 'arbiter', text: `[agent ${id} finished, status idle]\n${text}` });
export const reported = (id: string, text: string, cost: number): Ev => ({ type: 'result', agentId: id, text, costUsd: cost, usage: { input: 21000, output: 900, cacheRead: 180000, cacheCreate: 0 }, verdict: 'none', failed: false });
export const usedContext = (id: string): Ev => ({ type: 'context', agentId: id, tokens: 34000, max: 200000, window: 200000, soft: 100000, cap: 120000 });
export const note = (from: string, to: string[], text: string): Ev => ({ type: 'board', from, to, text, n: 1 });
export { post };

// The chat pane the way a widescreen desk keeps it: 45% of the viewport, the middle of the user's own
// 40-50% band. The width is the --panel-w css var the drag grip writes (panelgeom.js persists it as
// jarvis.panel); the shot sets the var directly, after the viewport is final - a resize re-applies the
// stored box, so the call order matters.
export const wideChat = (page: Page, share = 0.45) => page.evaluate((s) => {
  // The chat pane the way a widescreen desk keeps it: 45% of the viewport. The width goes through the
  // product's own per-workspace geometry (a dragged box, jarvis.panel.<ws>): the bare --panel-w var alone
  // is gone the moment any later setPanel re-applies the workspace's remembered or stepped-default box.
  const geo = { w: Math.round(innerWidth * s), x: 16, t: 56, b: 16 };
  const hooks = window as unknown as { WS: string; setPanel: (p: typeof geo) => void }; // the e2e hooks (testhooks.js)
  localStorage.setItem(`jarvis.panel.${hooks.WS}`, JSON.stringify(geo));
  hooks.setPanel(geo);
  // Narrowing the pane from the stepped default re-wraps the log taller than the 40px window the product's
  // resize pin covers: re-take the bottom the way a user parked at the newest line sits (appends stick again).
  const log = document.getElementById('log');
  if (log) log.scrollTop = log.scrollHeight;
}, share);
// Asserts the open chat pane really sits in the 40-50% band of the frame.
export const expectChatWide = (page: Page) => expect.poll(async () => page.evaluate(() => {
  const p = document.querySelector<HTMLElement>('#panel')!;
  const share = p.getBoundingClientRect().width / innerWidth;
  return p.classList.contains('open') && share >= 0.40 && share <= 0.50;
})).toBe(true);
// Asserts the seeded history overflows the chat pane - the thin scrollbar's thumb shows, the way a
// workspace with real work behind it keeps it - and the log sits at its bottom, so the shot's own story
// stays in frame with the history above it.
export const expectChatHistory = (page: Page) => expect.poll(async () => page.evaluate(() => {
  const log = document.querySelector<HTMLElement>('#log')!;
  return log.scrollHeight - log.clientHeight > 300 && log.scrollHeight - log.scrollTop - log.clientHeight < 2;
})).toBe(true);
// A restored or re-seeded workspace settles its nodes on .8s transitions: wait until every transform and
// the viewBox hold still across two frames, then shoot. A graph shot without this catches nodes mid-flight.
export const settled = (page: Page) => expect.poll(() => page.evaluate(() => new Promise<boolean>((resolve) => {
  const read = () => [...document.querySelectorAll('#nodes .node')].map((n) => getComputedStyle(n).transform).join('|') + '#' + document.getElementById('view')!.getAttribute('viewBox');
  const now = read();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(now === read())));
})), { timeout: 15_000 }).toBe(true);

// Grows the named panel zones to their content the way a user's grip drag stores it: a stored height
// wins over the capped default on every later redraw, so every row and tile of a shot is on screen.
export const growZones = (page: Page, ws: string, ids: string[]) => expect.poll(() => page.evaluate(([k, ids]) => {
  const all = JSON.parse(localStorage.getItem(k) ?? '{}');
  let done = true;
  for (const id of ids) {
    const b = document.getElementById(`pnb-${id}`)!;
    b.style.height = '';
    const h = Math.ceil(b.scrollHeight) + 12;
    all[id] = { ...all[id], h };
    b.style.height = `${h}px`;
    done = done && b.scrollHeight - b.clientHeight <= 1;
  }
  localStorage.setItem(k, JSON.stringify(all));
  return done;
}, [`jarvis.panels.${ws}`, ids] as [string, string[]])).toBe(true);

// The map's auto-fit (fit(), graph.js) centers the content's bounding box, not Jarvis himself: an
// asymmetric scene leaves the core off the middle of the space left of the chat, and the product's
// dblclick reset (mapinput.js) only clears a user's pan, zoom and dragged nodes - it never moves the
// core. A docs picture tells its story around Jarvis, so every graph shot parks the view the way the
// reader's own centered desk looks: one zero-delta wheel tick first (the product's own input path marks
// the view as the user's, so userView holds and no later auto-fit re-centers the content box and undoes
// the parked core; a zero delta also means the tick moves no pixel, the zoom stays exactly as the
// auto-fit left it, so the per-phase re-anchors of a video never drift the framing), then the core on
// the middle of the map's width - the vertical framing stays exactly as the auto-fit left it.
export const centerCore = (page: Page, o: { vertical?: boolean } = {}) => page.evaluate((vert) => {
  const svg = document.getElementById('view')!;
  const r = svg.getBoundingClientRect();
  svg.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, clientX: r.left + 10, clientY: 10 }));
  const [, y, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number);
  svg.setAttribute('viewBox', `${-w / 2} ${vert ? -h / 2 : y} ${w} ${h}`);
}, o.vertical ?? false);
