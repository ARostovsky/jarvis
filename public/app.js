const ARBITER = 'arbiter', R = 300; // internal id, shown as Jarvis
const wsJobSources = new Map(); // workspace id -> its job source allow-list (empty or unset = all approved)
const wsNames = new Map(); // workspace id -> name, for messages between workspaces
const wsConn = new Map(); // workspace id -> its own connection id (none = the default)
let connList = { default: null, connections: [] }; // from /connections; the API never sends a key
const wsNotes = new Map(); // workspace id -> notes folder, for the RESET warning
const wsLive = new Set(); // workspaces whose arbiter has a live session: only then RESET asks it to save first
const who = (id) => (id === ARBITER ? 'jarvis' : wsNames.get(id) ?? id);
const nameOf = (id) => (id === ARBITER ? 'Jarvis' : agents.get(id)?.agent.name);
const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.appendChild(e);
  return e;
};
// localStorage can be blocked or hold junk: reads fall back to {}, failed writes are ignored.
const arr = (x) => (Array.isArray(x) ? x : []); // a hand-edited or corrupt localStorage value must not break the render
const loadJson = (key) => { try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; } };
const saveJson = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };
const short = (s, n) => (s = String(s ?? '').replace(/\s+/g, ' ')).length > n ? s.slice(0, n) + '…' : s;

const agents = new Map(); // id -> { agent, g, link, log: [] }
let selected = null;

const pos = (id) => (id === 'user' ? { x: 0, y: 400 } : agents.get(id)?.p ?? { x: 0, y: 0 }); // Jarvis has no p: it sits at the origin

const kidsOf = (id) => [...agents.values()].filter((a) => (a.agent.parentId ?? ARBITER) === id && a.agent.id !== ARBITER);

// Jarvis's agents sit on an inner ring, sub-agents on an outer ring inside their lead's own sector, so fans never cross.
// Both rings grow until every node is GAP from its neighbours; the x axis is stretched to the window's shape.
const GAP = 165; // node plus its labels, measured along the ring's short (vertical) axis
const RING_GAP = 230; // inner ring to outer ring
function layout() {
  if (replaying) return; // the snapshot replay lays out once, at `ready`: per event it would fold and unfold groups that settle later and cost O(agents) each
  const all = kidsOf(ARBITER), foldJ = isFolded(ARBITER), hand = hiddenByHand();
  const keep = (a) => !hand[a.agent.id] && (!foldJ || busyTree(a) || a.agent.id === selected || a.agent.id === parentOf(selected));
  const tops = all.filter(keep);
  all.filter((a) => !tops.includes(a)).forEach((a) => {
    for (const n of [a, ...kidsOf(a.agent.id)]) {
      if (!n.pinned) n.p = { x: 0, y: 0 };
      n.hidden = true;
      n.g.classList.add('folded');
      n.link.classList.add('folded');
    }
  });
  tops.forEach((a) => { a.hidden = false; a.g.classList.remove('folded'); a.link.classList.remove('folded'); });
  $('coreBadge').classList.toggle('folded', !all.length);
  $('coreBadge').lastChild.textContent = all.length > tops.length ? `+${all.length - tops.length}` : '−';
  const subsOf = new Map(tops.map((a) => [a, kidsOf(a.agent.id)]));
  const shownSubs = (a) => (isFolded(a.agent.id) ? 0 : subsOf.get(a).length);
  // Angle each top agent needs: room for itself on the inner ring, or for its fan on the outer one.
  const need = (r1) => tops.map((a) => Math.max(GAP / r1, (shownSubs(a) * GAP) / (r1 + RING_GAP)));
  let r1 = R;
  while (need(r1).reduce((x, y) => x + y, 0) > 2 * Math.PI) r1 += 20;
  const want = need(r1), scale = (2 * Math.PI) / (want.reduce((x, y) => x + y, 0) || 1);
  const sx = Math.min(Math.max(screenAspect() * 0.85, 1.2), 2.4);
  const at = (t, r) => ({ x: Math.cos(t) * r * sx, y: Math.sin(t) * r });
  let t0 = -Math.PI / 2 - (want[0] ?? 0) * scale / 2; // first agent straight above Jarvis
  tops.forEach((a, i) => {
    const span = want[i] * scale, mid = t0 + span / 2;
    if (!a.pinned) a.p = at(mid, r1);
    place(a);
    const subs = subsOf.get(a), fold = isFolded(a.agent.id);
    a.badge.classList.toggle('folded', !subs.length);
    a.badge.lastChild.textContent = fold ? `+${subs.length}` : '−';
    a.badge.firstChild.setAttribute('r', fold && subs.length > 9 ? 15 : 12);
    subs.forEach((c, j) => {
      if (!c.pinned) c.p = fold ? { ...a.p } : at(t0 + ((j + 0.5) * span) / subs.length, r1 + RING_GAP);
      c.hidden = fold;
      c.g.classList.toggle('folded', fold);
      c.link.classList.toggle('folded', fold);
      place(c);
    });
    t0 += span;
  });
  fit();
}

// Until the user pans or zooms, keep every node in view.
let userView = false;
const HOME = { x: -600, y: -400, w: 1200, h: 800 };
function fit() {
  if (userView) return;
  // Fit the actual content (core with its label, nodes with theirs) plus a margin, not a fixed home box.
  let x0 = -150, y0 = -140, x1 = 150, y1 = 170;
  agents.forEach((a) => {
    if (!a.p || a.hidden || a.agent.id === ARBITER) return;
    x0 = Math.min(x0, a.p.x - 110); x1 = Math.max(x1, a.p.x + 110);
    y0 = Math.min(y0, a.p.y - 70); y1 = Math.max(y1, a.p.y + 100);
  });
  const pad = 40;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  // Never zoom in so far that a lone core fills the screen.
  const minH = 560;
  if (y1 - y0 < minH) { const c = (y0 + y1) / 2; y0 = c - minH / 2; y1 = c + minH / 2; }
  // Grow the short side so the viewBox matches the window: no letterboxing.
  let w = x1 - x0, h = y1 - y0;
  const asp = screenAspect();
  if (w / h < asp) w = h * asp; else h = w / asp;
  Object.assign(vb, { x: (x0 + x1 - w) / 2, y: (y0 + y1 - h) / 2, w, h });
  applyVB();
}
const screenAspect = () => { const r = $('view').getBoundingClientRect(); return r.width / r.height || 1.5; };

function place(a) {
  a.g.style.transform = `translate(${a.p.x}px, ${a.p.y}px)`;
  const parentId = a.agent.parentId ?? ARBITER, o = pos(parentId);
  const dx = a.p.x - o.x, dy = a.p.y - o.y, d = Math.hypot(dx, dy) || 1;
  const k = Math.min(1, (parentId === ARBITER ? 100 : 50) / d); // start at the parent's edge, not its center
  a.link.setAttribute('x1', o.x + dx * k);
  a.link.setAttribute('y1', o.y + dy * k);
  a.link.setAttribute('x2', a.p.x);
  a.link.setAttribute('y2', a.p.y);
}

// A lead folds its sub-agents into a +N badge while none of them is working, and unfolds when one gets a task.
// Clicking the badge overrides that (remembered per workspace) until auto agrees with it again.
const active = (a) => ['running', 'waiting'].includes(a.agent.status);
const overrides = {};
const override = () => overrides[WS] ??= (() => {
  const v = loadJson(`jarvis.collapsed.${WS}`);
  return Array.isArray(v) ? Object.fromEntries(v.map((id) => [id, true])) : v; // older format: list of folded ids
})();
// Jarvis folds differently: it hides only groups that have been idle for a while, and does so on its own once it has more than 8 agents.
const JARVIS_FOLD_AT = 8, IDLE_HIDE_MS = 10 * 60 * 1000;
const fresh = (a) => active(a) || Date.now() - (a.since ?? 0) < IDLE_HIDE_MS;
const busyTree = (a) => fresh(a) || kidsOf(a.agent.id).some(fresh);
// Idle time passes without events, so check now and then whether a group should go.
setInterval(() => { if (isFolded(ARBITER) && kidsOf(ARBITER).some((a) => !a.hidden && !busyTree(a) && a.agent.id !== selected && a.agent.id !== parentOf(selected))) layout(); }, 30000);
const autoFold = (id) => (id === ARBITER ? kidsOf(ARBITER).length > JARVIS_FOLD_AT : !kidsOf(id).some(active));
const isFolded = (id) => override()[id] ?? autoFold(id);
const saveOverride = () => saveJson(`jarvis.collapsed.${WS}`, override());
// Single agents of Jarvis can be hidden by hand; one comes back when it, or one of its sub-agents, turns busy after the hide time (by the event's `at`, so replayed history from before the hide never unhides).
const hiddenSets = {};
// Entries from before hide times were stored are `true`: they count as hidden now, so replayed history stays older and live work still unhides.
const hiddenByHand = () => hiddenSets[WS] ??= Object.fromEntries(Object.entries(loadJson(`jarvis.hidden.${WS}`)).map(([id, v]) => [id, v === true ? Date.now() : v]));
function hideAgent(id, on) {
  if (on) hiddenByHand()[id] = Date.now(); else delete hiddenByHand()[id];
  saveJson(`jarvis.hidden.${WS}`, hiddenByHand());
  layout();
  leaveHidden();
}
// After the user hides the agent whose chat is open, fall back to Jarvis's chat. Automatic folding never hides the selected agent.
const leaveHidden = () => { if (selected && agents.get(selected)?.hidden) select(ARBITER); };
// Jarvis's badge: with anything hidden it shows everything, otherwise it hides the idle agents.
const anyHidden = () => kidsOf(ARBITER).some((a) => a.hidden);
const idleShown = () => kidsOf(ARBITER).filter((a) => !a.hidden && !active(a) && !kidsOf(a.agent.id).some(active));
const toggleJarvis = () => (anyHidden() ? showAll() : hideIdle());
function showAll() {
  hiddenSets[WS] = {};
  saveJson(`jarvis.hidden.${WS}`, {});
  override()[ARBITER] = false; // until the user hides idle agents again
  saveOverride();
  layout();
}
// Hides every group idle right now, the selected one too, and hands hiding back to auto.
function hideIdle() {
  for (const a of idleShown()) hiddenByHand()[a.agent.id] = Date.now();
  saveJson(`jarvis.hidden.${WS}`, hiddenByHand());
  delete override()[ARBITER];
  saveOverride();
  layout();
  leaveHidden();
}
function toggleCollapse(id) {
  const o = override(), want = !isFolded(id);
  if (want === autoFold(id)) delete o[id]; else o[id] = want;
  saveOverride();
  layout();
  leaveHidden();
}

// Positions of dragged nodes survive page reloads.
const posKey = () => `jarvis.positions.${WS}`;
const savedPos = () => loadJson(posKey());
const savePos = (id, p) => saveJson(posKey(), { ...savedPos(), [id]: p });

function addAgent(agent, at = Date.now()) {
  if (agents.has(agent.id)) return Object.assign(agents.get(agent.id).agent, agent);
  if (agent.id === ARBITER) {
    agents.set(ARBITER, { agent, g: $('core'), log: [], loaded: true });
    return setStatus(ARBITER, agent.status, at);
  }
  const fold = replaying ? ' folded' : ''; // unplaced until `ready` lays them out
  const link = el('line', { class: 'link' + fold, x1: 0, y1: 0, x2: 0, y2: 0 }, $('links'));
  const g = el('g', { class: 'node' + fold, role: 'button', tabindex: 0 }, $('nodes'));
  el('circle', { class: 'halo', r: 50 }, g);
  el('circle', { class: 'ring', r: 38 }, g);
  el('text', { y: 5 }, g).textContent = short(agent.name, 12);
  const sub = el('text', { class: 'sub', y: 72 }, g); // labels start below the selection reticle (r 58)
  const act = el('text', { class: 'act', y: 88 }, g);
  const badge = el('g', { class: 'badge folded' }, g);
  el('circle', { cx: 36, cy: -36, r: 12 }, badge);
  el('text', { x: 36, y: -32 }, badge);
  badge.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); toggleCollapse(agent.id); });
  draggable(g, agent.id);
  g.oncontextmenu = (ev) => menu(ev, [
    ['Open log', () => select(agent.id)],
    ['Model…', () => pickModel(agent.id)],
    ['Effort…', () => pickEffort(agent.id)],
    ...(kidsOf(agent.id).length ? [[isFolded(agent.id) ? 'Expand sub-agents' : 'Collapse sub-agents', () => toggleCollapse(agent.id)]] : []),
    ...((agent.parentId ?? ARBITER) === ARBITER ? [['Hide', () => hideAgent(agent.id, true)]] : []),
    ...(agent.parentId && agent.parentId !== ARBITER ? [['Collapse with siblings', () => toggleCollapse(agent.parentId)]] : []), // a visible sub-agent means its lead is unfolded
    ...(stoppable(agent.id) ? [['Stop', () => post('/stop', { id: agent.id })]] : []),
    ['Delete agent…', () => deleteAgentUi(agent.id), true],
  ]);
  g.onkeydown = (e) => { if (e.key === 'Enter') select(agent.id); };
  const p = savedPos()[agent.id];
  agents.set(agent.id, { agent, g, link, sub, act, badge, log: [], loaded: !replaying, p, pinned: !!p });
  if (agent.parentId && agent.parentId !== ARBITER) link.classList.add('sublink');
  setStatus(agent.id, agent.status, at);
  layout();
}

function removeAgent(id) {
  const a = agents.get(id);
  if (!a || id === ARBITER) return;
  a.g.remove();
  a.link.remove();
  agents.delete(id);
  if (selected === id) $('pclose').onclick();
  layout();
}

function setStatus(id, status, at = Date.now()) {
  const a = agents.get(id);
  if (!a) return;
  const was = active(a);
  a.agent.status = status;
  if (was !== active(a) || a.since === undefined) a.since = at; // start of the current busy or idle stretch
  const lead = a.agent.parentId;
  if (was !== active(a) && lead) {
    // Replayed history must not drop overrides or unhide: its stretches are old, and the snapshot is replayed on every workspace switch.
    if (!replaying && lead !== ARBITER && override()[lead] === autoFold(lead)) { delete override()[lead]; saveOverride(); }
    const top = lead === ARBITER ? id : lead;
    if (active(a) && at > hiddenByHand()[top]) { delete hiddenByHand()[top]; saveJson(`jarvis.hidden.${WS}`, hiddenByHand()); }
    layout(); // may fold or unfold its lead, or show it among Jarvis's busy agents
  }
  a.g.classList.remove('running', 'idle', 'waiting', 'error', 'stopped');
  a.g.classList.add(status);
  if (a.sub) a.sub.textContent = [status, a.agent.model, a.agent.effort, ctxPct(a.agent) && `${ctxPct(a.agent)}%`].filter(Boolean).join(' · ');
  if (a.link) a.link.style.stroke = status === 'running' ? 'var(--cyan)' : '';
  a.link?.classList.toggle('stopped', status === 'stopped');
  if (id === selected) syncStop();
}

// STOP only means something while an agent is working or waiting for you.
const stoppable = (id) => ['running', 'waiting'].includes(agents.get(id)?.agent.status);
const syncStop = () => {
  $('pstop').hidden = !stoppable(selected);
  $('pcompact').hidden = stoppable(selected) || !agents.get(selected)?.agent.sessionId; // compact needs an idle session with history
  $('preset').hidden = selected !== ARBITER || $('pcompact').hidden;
};
// Share of the context window used after the last turn; 0 until the first measurement.
const ctxPct = (ag) => ag.context ? Math.round(100 * ag.context.tokens / ag.context.max) : 0;
const kTok = (n) => `${Math.round(n / 1000)}k`;

function pulse(from, to, cls = '') {
  const shown = (id) => (agents.get(id)?.hidden ? shown(agents.get(id).agent.parentId ?? ARBITER) : id); // a folded agent pulses from the nearest shown ancestor
  const a = pos(shown(from)), b = pos(shown(to));
  const dot = el('circle', { class: `pulse ${cls}`, r: 5 }, $('pulses'));
  const t0 = performance.now(), dur = 900;
  (function step(now) {
    const t = Math.min((now - t0) / dur, 1), e = t * t * (3 - 2 * t);
    dot.setAttribute('cx', a.x + (b.x - a.x) * e);
    dot.setAttribute('cy', a.y + (b.y - a.y) * e);
    dot.setAttribute('r', 5 + Math.sin(t * Math.PI) * 3);
    t < 1 ? requestAnimationFrame(step) : dot.remove();
  })(t0);
}

// `cost` is shown as a separate part of the line so the cost filter can hide just that.
function log(id, cls, text, cost, at) {
  const a = agents.get(id);
  if (!a) return;
  if (!a.loaded) { if (!replaying) a.log.push({ cls, text, cost, at, pos: curPos }); return; } // the snapshot has no lines of an agent until its log is opened; lines that arrive live meanwhile wait for `loadLog`
  if (a.pos !== undefined && curPos <= a.pos) return; // the fetched log already holds it (a loaded log answered after this event was sent)
  a.log.push({ cls, text, cost, at });
  if (selected === id && !replaying) appendLog(cls, text, cost, at); // a replay is shown by `showLog` at `ready`
}
// The log lines [agent, cls, text, cost] an event adds. `statusOf(id)` is the agent's status at that point of the log.
function logLines(e, statusOf) {
  switch (e.type) {
    case 'text': return [[e.agentId, '', e.text]];
    case 'tool': return [[e.agentId, 'tool', `→ ${e.name} ${short(JSON.stringify(e.input), 400)}`]];
    case 'routed': {
      // Messages from the user or from the agent's own parent are its inputs; from anyone else, reports.
      const input = e.from === 'user' || e.from === parentOf(e.to);
      return [[e.to, input ? 'user' : 'report', `⇐ ${who(e.from)}: ${e.text}`], ...(e.from !== 'user' ? [[e.from, 'outgoing', `⇒ ${who(e.to)}: ${short(e.text, 300)}`]] : [])];
    }
    case 'board': {
      const to = e.to.includes('all') ? [...agents.keys()].filter((id) => id !== e.from) : e.to;
      return [[e.from, 'note', `✎ board #${e.n} → ${e.to.map(who).join(', ')}: ${e.text}`], ...to.map((id) => [id, 'note', `✎ board #${e.n} from ${who(e.from)}: ${e.text}`])];
    }
    case 'intercom': return [[ARBITER, 'note', `✉ from ${e.fromName}: ${e.text}`]];
    case 'result': { // an error result's text says why (error: <subtype>). The status error may come after the result (the server sets it once the git work of the turn end is done), so `failed` decides; logs from before `failed` existed hold the status error before the result
      const st = statusOf(e.agentId);
      return [[e.agentId, 'result', st === 'stopped' ? '■ stopped' : st === 'error' || e.failed ? `■ ${e.text}` : '■ done', ` · $${e.costUsd.toFixed(3)}`]];
    }
    case 'compacted': return [[e.agentId, 'result', e.trigger === 'reset' ? `⇣ context reset at ${kTok(e.pre)}` : `⇣ ${e.trigger === 'auto' ? 'auto-' : ''}compacted ${kTok(e.pre)}${e.post ? ` → ${kTok(e.post)}` : ''}`]];
  }
  return [];
}
const logEvent = (e) => logLines(e, (id) => agents.get(id)?.agent.status).forEach(([id, cls, text, cost]) => log(id, cls, text, cost, e.at));
// The log of an agent other than Jarvis is fetched when it is opened (the snapshot would be the history of every agent). Lines that came live meanwhile and are not in the answer follow it.
function loadLog(id) {
  const a = agents.get(id), ws = WS;
  if (!a || a.loaded) return Promise.resolve();
  return (a.loading ??= fetch(`/agent-log?ws=${encodeURIComponent(ws)}&id=${encodeURIComponent(id)}`).then((r) => { if (!r.ok) throw new Error(`log ${r.status}`); return r.json(); }).then(({ pos, events }) => {
    if (WS !== ws) return;
    if (agents.get(id) !== a) return loadLog(id); // the stream reconnected meanwhile: the entry is a new one
    let st;
    const lines = [];
    for (const e of events) { if (e.type === 'status') st = e.status; else for (const [to, cls, text, cost] of logLines(e, () => st)) if (to === id) lines.push({ cls, text, cost, at: e.at }); }
    a.log = [...lines, ...a.log.filter((l) => l.pos > pos)];
    a.pos = pos;
    a.loaded = true;
  }).finally(() => { a.loading = null; }));
}
// What model an agent really runs: what its session reported, else what was asked for, else the settings default.
let ceilingDefault = 50, settingsModel = null, arbiterModel = null, voice = false, voiceAutosend = true, voiceMaxS = 60;
const modelLabel = (ag) => ag.runtimeModel ?? ag.model ?? (ag.id === ARBITER ? arbiterModel : settingsModel) ?? '';
// Cost of an agent plus everything it spawned, recursively.
const subtreeCost = (id) => (agents.get(id)?.agent.costUsd ?? 0) + kidsOf(id).reduce((s, c) => s + subtreeCost(c.agent.id), 0);
function renderTitle() {
  const a = agents.get(selected);
  if (!a) return;
  const name = selected === ARBITER ? 'JARVIS' : `${a.agent.name.toUpperCase()} · ${selected}`;
  const cfg = [modelLabel(a.agent), a.agent.effort ?? 'medium'].filter(Boolean).join(' · ');
  const own = a.agent.costUsd ?? 0, total = subtreeCost(selected);
  $('ptitle').textContent = name;
  const sp = $('stepprompt'); // a pipeline step agent's static system prompt, shown collapsed
  sp.hidden = !a.agent.stepPrompt;
  sp.querySelector('pre').textContent = a.agent.stepPrompt ?? '';
  renderVia();
  $('ptitle').title = `${cfg}\n$${own.toFixed(3)} own${total > own ? `, $${total.toFixed(3)} with sub-agents` : ''}`;
  const ctx = a.agent.context;
  const item = (text, cls = '', title = '') => Object.assign(document.createElement('span'), { textContent: text, className: cls, title });
  const cost = item(`$${own.toFixed(2)}`);
  if (selected === ARBITER && wsCost.ceiling > 0) { // the workspace total (what the ceiling counts) with the ceiling, coloured like the tab badge; the same number is not shown twice when Jarvis is the only spender
    const { usd, ceiling } = wsCost, pct = Math.floor(usd / ceiling * 100);
    cost.append(' ', item(usd > own + 0.0005 ? `(Σ $${usd.toFixed(2)} / $${ceiling})` : `/ $${ceiling}`, pct >= 100 ? 'full' : pct >= 80 ? 'warn' : '', 'Workspace total of all agents / cost ceiling'));
  } else if (total > own + 0.0005) cost.append(' ', item(`(Σ $${total.toFixed(2)})`));
  // Items are never broken inside; a long line wraps between them, the dot stays with the item before it.
  const parts = [modelLabel(a.agent), a.agent.effort ?? 'medium'].filter(Boolean).map((t) => item(t)).concat(cost, ctx ? item(`ctx ${kTok(ctx.tokens)}/${kTok(ctx.max)} (${ctxPct(a.agent)}%)`) : []);
  $('pmeta').replaceChildren(...parts.flatMap((p, i) => (i ? ['\u00a0· ', p] : [p])));
  $('pmeta').classList.toggle('full', ctxPct(a.agent) >= 80);
}
const wsCost = { usd: 0, ceiling: 0 }; // total and ceiling of the open workspace, from the tab poll
const atBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 40;
// Relative chat paths: one batched POST /local-file/resolve per 50 ms of rendering (per workspace), answers cached 30 s (misses too), so a long log is a few requests, not one per word.
const relCache = new Map(), relWait = new Map();
let relTimer = 0;
function resolveRel(q, found) {
  const key = `${WS}\0${q}`, hit = relCache.get(key);
  if (hit && Date.now() - hit.t < 30000) return void (hit.abs && found(hit.abs));
  if (!relWait.has(key)) relWait.set(key, []);
  relWait.get(key).push(found);
  relTimer ||= setTimeout(async () => {
    relTimer = 0;
    const batch = [...relWait.entries()].map(([k, cbs]) => ({ k, ws: k.slice(0, k.indexOf('\0')), p: k.slice(k.indexOf('\0') + 1), cbs }));
    relWait.clear();
    for (const ws of new Set(batch.map((b) => b.ws))) {
      const mine = batch.filter((b) => b.ws === ws);
      for (let i = 0; i < mine.length; i += 50) {
        const part = mine.slice(i, i + 50);
        const got = await postJson('/local-file/resolve', { ws, paths: part.map((b) => b.p) }).then((r) => (r.ok ? r.json() : {}), () => ({}));
        for (const b of part) {
          const abs = got[b.p] ?? null;
          relCache.set(b.k, { abs, t: Date.now() });
          if (abs) b.cbs.forEach((f) => f(abs));
        }
      }
    }
  }, 50);
}
// Markdown subset agents use: ``` fences, pipe tables, `code`, **bold**, [label](url) and bare URLs (http/https only). Built with DOM nodes, never innerHTML, so agent text cannot inject markup.
function inlineMd(text) {
  const link = (href, label, rel = 'noopener noreferrer') => Object.assign(document.createElement('a'), { href, textContent: label, target: '_blank', rel });
  // Path to a local file, served by /local-file (the server decides what is allowed): absolute, or relative with an optional :line[:col] (resolved lazily by resolveRel, plain text unless the server finds a file). Not after a word char, "/" or ":" so URLs stay text.
  const EXT = 'png|jpe?g|webp|gif|svg|pdf|txt|md|log|json|tsx?|m?js|css|html|ya?ml|toml|py';
  const FILE = `(?:[\\w.@+~-]+\\/)*[\\w.@+~-]+\\.(?:${EXT})`;
  const PATH = new RegExp(`((?<![\\w/.:~@-])(?:\\/${FILE}|${FILE}(?::\\d+(?::\\d+)?)?)(?![\\w/]|\\.\\w))`, 'i');
  // Plain left click opens the file in the system program (POST /local-file/open); the href stays for middle/ctrl-click.
  const openFile = (q) => (e) => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    postJson('/local-file/open', { path: q }).then(async (r) => {
      if (r.ok) return note('opened in system viewer');
      if (r.status === 415) return void window.open(`/local-file?path=${encodeURIComponent(q)}`, '_blank', 'noopener'); // html/svg: browser tab only
      toast(`open failed: ${r.status === 404 ? 'file not available' : r.status === 429 ? 'too many opens, wait a moment' : (await r.json().catch(() => ({}))).error ?? r.status}`);
    }, () => toast('open failed: server not reachable'));
  };
  const fileLink = (q, abs) => { const a = link(`/local-file?path=${encodeURIComponent(abs)}`, q, 'noopener'); a.onclick = openFile(abs); return a; };
  const paths = (t) => t.split(PATH).map((q, i) => {
    if (i % 2 === 0) return document.createTextNode(q);
    if (q[0] === '/') return fileLink(q, q);
    const span = document.createElement('span');
    span.textContent = q;
    resolveRel(q, (abs) => span.replaceWith(fileLink(q, abs)));
    return span;
  });
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\)|https?:\/\/[^\s<>]+)/).flatMap((p, i) => {
    if (i % 2 === 0) return paths(p);
    if (p[0] === '`') { const c = document.createElement('code'); c.append(...paths(p.slice(1, -1))); return [c]; }
    if (p[0] === '*') return [Object.assign(document.createElement('strong'), { textContent: p.slice(2, -2) })];
    if (p[0] === '[') { const m = p.match(/^\[(.+)\]\((.+)\)$/); return [/^https?:\/\//i.test(m[2]) ? link(m[2], m[1]) : document.createTextNode(p)]; }
    let url = p; // bare URL: trailing punctuation, and a ")" with no "(" before it, belong to the sentence
    while (/[.,;:!?'"\]]$/.test(url) || (url.endsWith(')') && !url.includes('('))) url = url.slice(0, -1);
    return [link(url, url), document.createTextNode(p.slice(url.length))];
  });
}
function renderMd(text) {
  const out = [], lines = text.split('\n'), para = [];
  const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const flush = () => {
    while (para.length && !para[0].trim()) para.shift();
    while (para.length && !para.at(-1).trim()) para.pop();
    if (para.length) out.push(...inlineMd(para.join('\n')));
    para.length = 0;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      const src = code.join('\n'), box = document.createElement('div'), btn = Object.assign(document.createElement('button'), { textContent: 'Copy', type: 'button' });
      const status = document.createElement('span'); // the label is covered by aria-label, so the result is announced here
      let timer;
      const show = (label) => { btn.textContent = status.textContent = label; clearTimeout(timer); timer = setTimeout(() => { btn.textContent = 'Copy'; status.textContent = ''; }, 1500); };
      status.setAttribute('role', 'status');
      btn.setAttribute('aria-label', 'Copy code');
      btn.onclick = async () => { try { await navigator.clipboard.writeText(src); show('Copied'); } catch { show('Failed'); } }; // no clipboard (insecure context) throws too
      box.className = 'codeblock';
      box.append(Object.assign(document.createElement('pre'), { textContent: src }), btn, status);
      out.push(box);
    } else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/.test(lines[i + 1] ?? '')) {
      flush();
      const table = document.createElement('table');
      const tr = (cells, tag) => table.appendChild(document.createElement('tr')).append(...cells.map((c) => { const td = document.createElement(tag); td.append(...inlineMd(c)); return td; }));
      tr(row(l), 'th');
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) tr(row(lines[i]), 'td');
      i--;
      out.push(table);
    } else para.push(l);
  }
  flush();
  return out;
}
// HH:MM local time, with the date when `at` is not from today. Shown by CSS from data-ts (View > Timestamps), so the text content stays as is.
const tsTime = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hour12: false }), tsDate = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }); // built once: toLocale*String builds a formatter per call
function fmtTs(at, now = Date.now()) {
  const d = new Date(at), t = tsTime.format(d);
  return d.toDateString() === new Date(now).toDateString() ? t : `${tsDate.format(d)} ${t}`;
}
function logLine(cls, text, cost, at) {
  const d = document.createElement('div');
  d.className = cls;
  if (Number.isFinite(at) && at > 0) d.dataset.ts = fmtTs(at); // events from before `at` existed (or with junk) show nothing
  if (cls === 'tool' || cls === 'meta') d.textContent = text; else d.append(...renderMd(text));
  if (cost) d.append(Object.assign(document.createElement('span'), { className: 'cost', textContent: cost }));
  return d;
}
// Builds the log of the selected agent, fetching it first when the snapshot did not carry it. Also run at `ready`, because a reconnect replaces the agent entries.
function showLog(id) {
  const a = agents.get(id);
  if (!a) return;
  fillLog(a);
  if (!a.loaded) loadLog(id).then(() => { const cur = agents.get(id); if (selected === id && cur?.loaded) { fillLog(cur); $('log').scrollTop = $('log').scrollHeight; } }, () => { if (selected === id) $('log').append(logLine('meta', 'could not load the log: select the agent again')); });
}
// One append and one scroll: following the bottom per line forced a layout per line. Only the last LOG_TAIL lines are built until "earlier lines" is clicked: a log of thousands of lines took seconds to lay out.
const LOG_TAIL = 300;
function fillLog(a, all = false) {
  const lines = a.loaded ? a.log : [], skip = all ? 0 : Math.max(0, lines.length - LOG_TAIL);
  const more = skip && Object.assign(logLine('meta', `▲ ${skip} earlier lines`), { onclick: () => { fillLog(a, true); $('log').scrollTop = 0; } });
  $('log').replaceChildren(...[a.agent.task && logLine('meta', `task: ${a.agent.task}`), a.agent.cwd && logLine('meta', `cwd: ${a.agent.cwd}`), more, ...(a.loaded ? lines.slice(skip).map((l) => logLine(l.cls, l.text, l.cost, l.at)) : [logLine('meta', 'loading the log…')])].filter(Boolean));
  if (more) more.classList.add('more');
}
function appendLog(cls, text, cost, at) {
  const box = $('log');
  const stick = atBottom(box);
  box.appendChild(logLine(cls, text, cost, at));
  if (stick) box.scrollTop = box.scrollHeight;
}

// Reticle and lineage for the selected node. Re-inserting #lock restarts its lock-on animation.
const lock = el('g', { id: 'lock' });
el('circle', { class: 'tk' }, lock);
el('circle', { class: 'br', pathLength: 100, 'stroke-dasharray': '14 11' }, lock);
function markSelected(id) {
  document.querySelectorAll('.node.selected, .node.kin, .link.lit').forEach((n) => n.classList.remove('selected', 'kin', 'lit'));
  lock.remove();
  $('nodes').classList.toggle('focus', !!id && id !== ARBITER);
  const a = agents.get(id);
  if (!a) return;
  const [r1, r2] = id === ARBITER ? [118, 108] : [58, 53];
  lock.children[0].setAttribute('r', r1);
  lock.children[1].setAttribute('r', r2);
  a.g.prepend(lock);
  if (id === ARBITER) return;
  a.g.classList.add('selected');
  for (let p = a; p && p.agent.id !== ARBITER; p = agents.get(p.agent.parentId ?? ARBITER)) {
    p.link.classList.add('lit');
    if (p !== a) p.g.classList.add('kin');
  }
}

const drafts = loadJson('jarvis.drafts'); // unsent #dinput text per `${workspace}/${agent}`
const draftKey = () => WS && selected && `${WS}/${selected}`;
function setDraft(text = $('dinput').value) { const k = draftKey(); if (!k) return; if (text) drafts[k] = text; else delete drafts[k]; saveJson('jarvis.drafts', drafts); }
function dropDrafts(ws) { for (const k in drafts) if (k.startsWith(`${ws}/`)) delete drafts[k]; saveJson('jarvis.drafts', drafts); }

function select(id) {
  setDraft();
  selected = id;
  $('dinput').value = drafts[draftKey()] ?? '';
  const a = agents.get(id);
  markSelected(id);
  renderTitle();
  $('pdelete').hidden = id === ARBITER;
  syncStop();
  applyView();
  renderPanels();
  $('viewMenu').classList.remove('open');
  showLog(id);
  $('panel').classList.add('open'); // first: a hidden panel has scrollHeight 0
  $('log').scrollTop = $('log').scrollHeight;
  document.body.classList.add('panel-open');
  $('dinput').oninput(); // after the panel is visible and sized: hidden, scrollHeight is 0
  // Every agent takes orders from its parent (Jarvis or a lead); a stray message from the user derails it, so typing needs a double-click first.
  const lead = id === ARBITER ? null : nameOf(parentOf(id)) ?? parentOf(id);
  unlocked = null; // select() locks again
  $('dinput').readOnly = !!lead;
  $('dinput').placeholder = lead ? `Works for ${lead} · double-click to write anyway` : `Message ${nameOf(id)}…  (Enter to send, Shift+Enter for new line)`;
  $('dinput').focus();
}

function showAsk(e) {
  if (document.querySelector(`[data-req="${CSS.escape(e.reqId)}"]`)) return;
  const card = document.createElement('div');
  card.className = 'ask';
  card.dataset.req = e.reqId;
  if (e.tool === 'AskUserQuestion' && Array.isArray(e.input?.questions)) return showQuestions(e, card);
  const title = document.createElement('div');
  title.textContent = `${e.agentId} wants ${e.tool}`;
  const pre = document.createElement('pre');
  pre.textContent = JSON.stringify(e.input, null, 2);
  const yes = Object.assign(document.createElement('button'), { textContent: 'ALLOW', onclick: () => post('/answer', { reqId: e.reqId, allow: true }) });
  const no = Object.assign(document.createElement('button'), { className: 'deny', textContent: 'DENY', onclick: () => post('/answer', { reqId: e.reqId, allow: false }) });
  card.append(title, pre, yes, no);
  $('asks').append(card);
}

// AskUserQuestion: pick options (or type an answer), sent back as input.answers keyed by question text.
function showQuestions(e, card) {
  const title = document.createElement('div');
  title.textContent = `${e.agentId} asks`;
  card.append(title);
  const send = Object.assign(document.createElement('button'), { textContent: 'ANSWER', disabled: true });
  const reads = e.input.questions.map((q) => {
    const box = document.createElement('div');
    box.className = 'q';
    const chip = Object.assign(document.createElement('span'), { className: 'chip', textContent: q.header || '' });
    box.append(chip, document.createTextNode(q.question));
    const opts = document.createElement('div');
    opts.className = 'opts';
    const picked = new Set();
    const unpick = (keep) => { for (const x of opts.querySelectorAll('button.on')) if (x !== keep) { x.classList.remove('on'); x.querySelector('pre')?.setAttribute('hidden', ''); } };
    for (const o of q.options || []) {
      const b = document.createElement('button');
      b.append(o.label);
      if (o.description) b.append(Object.assign(document.createElement('small'), { textContent: o.description }));
      const pre = o.preview ? Object.assign(document.createElement('pre'), { textContent: o.preview, hidden: true }) : null;
      if (pre) b.append(pre);
      b.onclick = () => {
        if (!q.multiSelect) { unpick(b); picked.clear(); }
        const on = b.classList.toggle('on');
        if (pre) pre.hidden = !on;
        on ? picked.add(o.label) : picked.delete(o.label);
        if (on && !q.multiSelect) other.value = '';
        check();
      };
      opts.append(b);
    }
    const other = Object.assign(document.createElement('input'), { placeholder: 'Other…' });
    other.oninput = () => {
      if (!q.multiSelect && other.value) { picked.clear(); unpick(); }
      check();
    };
    const notes = Object.assign(document.createElement('input'), { placeholder: 'Notes for the agent (optional)…' });
    box.append(opts, other, notes);
    card.append(box);
    return () => {
      const preview = (q.options || []).filter((o) => picked.has(o.label) && o.preview).map((o) => o.preview).join('\n\n');
      const note = Object.fromEntries([['preview', preview], ['notes', notes.value.trim()]].filter(([, v]) => v));
      return { q: q.question, answer: [...picked, other.value.trim()].filter(Boolean).join(', '), note };
    };
  });
  const check = () => { send.disabled = !reads.every((r) => r().answer); };
  send.onclick = () => {
    const all = reads.map((r) => r());
    post('/answer', { reqId: e.reqId, allow: true, answers: Object.fromEntries(all.map((r) => [r.q, r.answer])), annotations: Object.fromEntries(all.filter((r) => Object.keys(r.note).length).map((r) => [r.q, r.note])) });
  };
  const no = Object.assign(document.createElement('button'), { className: 'deny', textContent: 'SKIP', onclick: () => post('/answer', { reqId: e.reqId, allow: false }) });
  card.append(send, no);
  $('asks').append(card);
}

function speak(a) {
  a.g.classList.add('speaking');
  clearTimeout(a.speakT);
  a.speakT = setTimeout(() => a.g.classList.remove('speaking'), 120);
}
function endLive(id) {
  const a = agents.get(id);
  if (a) a.live = '';
  if (selected === id) $('log').querySelector('.live')?.remove();
}

let replaying = true, curPos = 0; // curPos: the log position of the live event being handled
const handlers = {
  ready: () => {
    replaying = false;
    // The replay's transitions skipped the override cleanup, so drop the overrides that now agree with auto.
    const o = override();
    for (const id in o) if (id !== ARBITER && o[id] === autoFold(id)) delete o[id];
    saveOverride();
    layout();
    if (!selected) select(ARBITER);
    else if (agents.has(selected)) { renderTitle(); syncStop(); showLog(selected); $('log').scrollTop = $('log').scrollHeight; } // after a reconnect: the entries are new
    else $('pclose').onclick(); // the open agent was removed while the link was down
  },
  delta: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.live = (a.live ?? '') + e.text;
    speak(a);
    if (a.act) a.act.textContent = '…' + a.live.replace(/\s+/g, ' ').slice(-22);
    if (selected === e.agentId) {
      const box = $('log');
      const stick = atBottom(box); // follow the stream only if the user hasn't scrolled up
      let live = box.querySelector('.live');
      if (!live) { appendLog('live', ''); live = box.querySelector('.live'); }
      live.textContent = a.live;
      if (stick) box.scrollTop = box.scrollHeight;
    }
  },
  spawned: (e) => addAgent(e.agent, e.at ?? 0),
  removed: (e) => removeAgent(e.agentId),
  status: (e) => setStatus(e.agentId, e.status, e.at ?? 0), // events from before `at` existed count as long ago
  text: (e) => { endLive(e.agentId); logEvent(e); },
  tool: (e) => {
    endLive(e.agentId);
    if (!e.slim) logEvent(e); // slim: the snapshot's last tool of an agent whose log is not loaded, just the label
    const a = agents.get(e.agentId);
    if (a?.act) a.act.textContent = short(e.name.replace(/^mcp__\w+?__/, ''), 18);
  },
  routed: (e) => {
    if (!replaying && agents.has(e.from)) pulse(e.from, e.to); // from another workspace there is no node to pulse from
    // Messages from the user or from the agent's own parent are its inputs; from anyone else, reports.
    logEvent(e);
  },
  board: (e) => {
    const to = e.to.includes('all') ? [...agents.keys()].filter((id) => id !== e.from) : e.to;
    if (!replaying) to.forEach((id) => pulse(e.from, id, 'note'));
    logEvent(e);
  },
  intercom: logEvent,
  result: (e) => {
    const a = agents.get(e.agentId);
    if (a) a.agent.costUsd = e.costUsd;
    if (!e.slim) logEvent(e); // slim: the snapshot's last result of an agent whose log is not loaded, just its cost
    renderTitle();
  },
  runtime: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.agent.runtimeModel = e.model;
    renderTitle();
  },
  config: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    if (e.model !== a.agent.model) a.agent.runtimeModel = undefined;
    Object.assign(a.agent, { model: e.model, effort: e.effort });
    setStatus(e.agentId, a.agent.status);
    renderTitle();
  },
  session: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.agent.sessionId = e.sessionId;
    if (e.agentId === selected) syncStop();
  },
  context: (e) => {
    const a = agents.get(e.agentId);
    if (!a) return;
    a.agent.context = { tokens: e.tokens, max: e.max };
    setStatus(e.agentId, a.agent.status);
    renderTitle();
  },
  compacted: logEvent,
  ask: showAsk,
  answered: (e) => document.querySelector(`[data-req="${CSS.escape(e.reqId)}"]`)?.remove(),
};

// ---- workspaces (tabs) ----
let WS = (() => { try { return localStorage.getItem('jarvis.ws'); } catch { return null; } })();
let es = null;

let tabsSig = '';
let shownWs = null;
let dragId = null;
const clearDrop = () => $('tabs').querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
const dropAfter = (ev, b) => ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2;
let archivedCount = 0;
async function refreshTabs() {
  let list, archived;
  try { ({ workspaces: list, archived, settingsModel, arbiterModel, voice, voiceAutosend, voiceMaxS = 60, ceilingDefault } = await (await fetch('/workspaces')).json()); } catch { return; }
  $('mic').hidden = !voice;
  if (Date.now() - jobSrcAt > 30000) loadJobSources(); // the server hashes every job source folder per call: not on each 2 s poll
  const cur = list.find((w) => w.id === WS);
  if (cur) { wsCost.usd = cur.costUsd ?? 0; wsCost.ceiling = cur.ceiling; renderTitle(); }
  wsNames.clear(); wsJobSources.clear(); wsConn.clear();
  wsNotes.clear(); wsLive.clear();
  list.forEach((w) => (wsNames.set(w.id, w.name), w.jobSources?.length && wsJobSources.set(w.id, w.jobSources), w.connectionId && wsConn.set(w.id, w.connectionId), w.notes && wsNotes.set(w.id, w.notes), w.arbiterLive && wsLive.add(w.id)));
  renderTitle();
  renderVia(); // the label of the open workspace, also at load before the first connections answer
  renderArchived(archived);
  if (!list.length) { // zero workspaces is valid: show the empty screen, no event stream
    if (WS) $('pclose').onclick();
    WS = null;
    renderVia();
    es?.close();
    es = null;
  } else {
    if (!list.some((w) => w.id === WS)) return switchTo(list[0].id);
    if (!es) connect();
  }
  document.body.classList.toggle('empty', !list.length);
  $('emptyArchive').hidden = !archived.length;
  archivedCount = archived.length;
  const pend = pendingProps().length;
  $('gear').title = pend ? `Settings, ${pend} job sources waiting for approval` : 'Settings';
  $('gear').classList.toggle('pending', !!pend);
  // Rebuilding every poll would swallow a click whose mousedown and mouseup straddle the rebuild.
  const sig = JSON.stringify([WS, list, archived.length, jobSrcList.map((p) => [p.name, p.status])]);
  if (sig === tabsSig || dragId) return; // a rebuild mid-drag would drop the dragged tab; ondragend catches up
  tabsSig = sig;
  const keepScroll = $('tabs').scrollLeft; // replaceChildren clamps scrollLeft to 0
  $('tabs').replaceChildren(...list.map((w) => {
    const b = document.createElement('button');
    b.className = w.id === WS ? 'active' : '';
    b.title = `${w.name} · ${w.project ?? 'no project folder'}${w.notes ? ` · notes ${w.notes}` : ''} · $${(w.costUsd ?? 0).toFixed(2)}${w.ceiling > 0 ? ` / $${w.ceiling}` : ', no ceiling'} · right-click for actions`;
    b.append(Object.assign(document.createElement('span'), { className: 'tn', textContent: w.name }));
    const pct = w.ceiling > 0 ? Math.floor((w.costUsd ?? 0) / w.ceiling * 100) : 0;
    if (pct >= 80) b.classList.add('hasc');
    if (pct >= 80) b.append(Object.assign(document.createElement('span'), { className: `tcost ${pct >= 100 ? 'full' : 'warn'}`, textContent: `${pct}%` }));
    if (w.waiting) b.append(Object.assign(document.createElement('span'), { className: 'dot wait', title: `${w.waiting} waiting for you` }));
    else if (w.running) b.append(Object.assign(document.createElement('span'), { className: 'dot run', title: `${w.running} running` }));
    if (w.intercom) b.append(Object.assign(document.createElement('span'), { className: 'mail', textContent: w.intercom, title: `${w.intercom} unread message(s) from other workspaces` }));
    for (const p of w.panels ?? []) if (p.badge?.text) b.append(Object.assign(document.createElement('span'), { className: `pbadge ${p.badge.level}`, textContent: p.badge.text, title: `${p.panelId === 'jobs' ? 'Jobs' : p.panelId}: ${p.badge.text}` }));
    b.onclick = () => switchTo(w.id);
    b.draggable = true;
    b.ondragstart = (ev) => { ev.dataTransfer.setData('text/plain', w.id); ev.dataTransfer.effectAllowed = 'move'; dragId = w.id; };
    b.ondragend = () => { dragId = null; clearDrop(); refreshTabs(); };
    b.ondragover = (ev) => {
      if (!dragId || dragId === w.id) return;
      ev.preventDefault();
      clearDrop();
      b.classList.add(dropAfter(ev, b) ? 'drop-after' : 'drop-before');
    };
    b.ondrop = (ev) => {
      ev.preventDefault();
      if (!dragId || dragId === w.id) return;
      const ids = list.map((x) => x.id).filter((id) => id !== dragId);
      ids.splice(ids.indexOf(w.id) + (dropAfter(ev, b) ? 1 : 0), 0, dragId);
      clearDrop();
      wsPost('/workspaces/reorder', { ids }).then(refreshTabs);
    };
    b.ondblclick = () => renameWs(w);
    b.oncontextmenu = (ev) => menu(ev, [
      ['Rename', () => renameWs(w)],
      ['Notes folder…', () => notesWs(w)],
      ['Connection…', () => connectionWs(w.id)],
      ['Cost ceiling…', () => ceilingWs(w)],
      ...(jobSrcList.length ? [['Job sources…', () => openJobSources(w)]] : []),
      ['Stop all agents', () => stopAllWs(w.id)],
      [archiving.has(w.id) ? 'Archiving…' : 'Archive workspace', archiving.has(w.id) ? null : () => archiveWs(w), true, archiving.has(w.id) ? 'an archive of this workspace is running' : undefined],
    ]);
    return b;
  }), Object.assign(document.createElement('button'), { textContent: '+', title: 'New workspace', onclick: openNewWs }));
  if ($('job-sources').open) renderJobSources();
  $('tabs').scrollLeft = keepScroll;
  if (shownWs !== WS) $('tabs').querySelector('button.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  shownWs = WS;
}

// Cost ceiling: empty = the default, 0 = none, else a number >= 0. The server checks it again.
const ceilText = (t) => { t = t.trim().replace(/^\$/, ''); if (!t) return { v: null }; const n = Number(t); return Number.isFinite(n) && n >= 0 ? { v: n } : { err: 'Must be a number >= 0 (0 = no ceiling); leave empty for the default.' }; };
const ceilShow = (input, err, msg) => { err.textContent = msg ?? ''; err.hidden = !msg; input.setAttribute('aria-invalid', msg ? 'true' : 'false'); };
$('wsCeil').addEventListener('input', () => ceilShow($('wsCeil'), $('wsCeilErr')));
$('ceilVal').addEventListener('input', () => ceilShow($('ceilVal'), $('ceilErr')));
let ceilFor = null;
function ceilingWs(w) {
  ceilFor = w;
  $('ceilVal').value = w.ceilingUsd ?? '';
  $('ceilVal').placeholder = `default (${ceilingDefault > 0 ? ceilingDefault : 'none'})`;
  $('ceilNote').textContent = `Spent $${(w.costUsd ?? 0).toFixed(2)} of ${w.ceiling > 0 ? `$${w.ceiling}${w.ceilingUsd === null ? ' (default)' : ''}` : 'no ceiling'}. At the ceiling no new agent starts; running agents go on. Takes effect at once.`;
  ceilShow($('ceilVal'), $('ceilErr'));
  $('ceilDlg').showModal();
  $('ceilVal').select();
}
$('ceilForm').onsubmit = async (ev) => {
  if (ev.submitter?.value !== 'ok') return;
  const c = ceilText($('ceilVal').value);
  if (c.err) { ev.preventDefault(); ceilShow($('ceilVal'), $('ceilErr'), c.err); return $('ceilVal').focus(); }
  ev.preventDefault();
  const r = await wsPost('/workspaces/ceiling', { ws: ceilFor.id, ceiling: c.v });
  if (!r.ok) return ceilShow($('ceilVal'), $('ceilErr'), r.text || 'The ceiling was not saved.');
  $('ceilDlg').close();
  refreshTabs();
};

async function renameWs(w) {
  const name = prompt('Rename workspace', w.name)?.trim();
  if (name && name !== w.name) {
    const r = await wsPost('/workspaces/rename', { ws: w.id, name });
    if (!r.ok) toast(`rename failed: ${r.text}`);
  }
  refreshTabs();
}

async function notesWs(w) {
  const notes = prompt('Notes folder (empty clears)', w.notes ?? '');
  if (notes !== null && notes.trim() !== (w.notes ?? '')) {
    const r = await wsPost('/workspaces/notes', { ws: w.id, notes: notes.trim() });
    if (!r.ok) toast(`notes failed: ${r.text}`);
  }
  refreshTabs();
}

async function stopAllWs(id) {
  const r = await wsPost('/stopall', { ws: id });
  if (!r.ok) toast(`stop failed: ${r.text}`);
  refreshTabs();
}

// Right-click menu: items are [label, action, danger?].
let menuFrom = null; // what had the focus before the menu opened: it gets it back when the menu closes
function menu(ev, items) {
  ev.preventDefault();
  ev.stopPropagation();
  const m = $('menu');
  if (!m.classList.contains('open')) menuFrom = document.activeElement;
  m.replaceChildren(...items.map(([label, run, danger, hint]) => Object.assign(document.createElement('button'), {
    textContent: label, className: danger ? 'danger' : '', role: 'menuitem', disabled: !run, title: hint ?? '', onclick: () => { closeMenu(); run(); }, // no run = disabled, the hint says why
  })));
  m.classList.add('open');
  m.style.left = `${Math.min(ev.clientX, innerWidth - m.offsetWidth - 8)}px`;
  m.style.top = `${Math.min(ev.clientY, innerHeight - m.offsetHeight - 8)}px`;
  (m.querySelector('button:not(:disabled)') ?? m.querySelector('button')).focus();
}
$('gear').onclick = (ev) => {
  const r = ev.currentTarget.getBoundingClientRect();
  menu({ preventDefault() {}, stopPropagation() {}, clientX: r.right, clientY: r.bottom + 4 }, [
    ['Archived workspaces…', archivedCount ? () => openArchived() : null, false, 'No archived workspaces'],
    ['Job sources…', () => openJobSources()],
    ['Connections…', openConnections],
  ]);
};
function closeMenu() {
  const m = $('menu'), was = m.classList.contains('open'), f = menuFrom;
  m.classList.remove('open'); menuFrom = null;
  if (was && f?.isConnected && (document.activeElement === document.body || m.contains(document.activeElement))) f.focus({ preventScroll: true });
}
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#menu')) closeMenu(); });
addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && $('menu').classList.contains('open')) { ev.stopPropagation(); closeMenu(); } }, true); // an open menu takes the Esc: it does not also close the agent panel

const postJson = (path, data) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
async function wsPost(path, data) {
  const r = await postJson(path, data);
  return { ok: r.ok, status: r.status, text: r.ok ? '' : await r.text(), json: r.ok ? await r.json().catch(() => null) : null };
}

const archiving = new Set(); // workspace ids with an archive in flight: a second click must not start another
async function archiveWs(w) {
  if (archiving.has(w.id)) return; // the menu item is disabled too; note() would hide the "Archiving…" status after 2.5 s
  archiving.add(w.id);
  const status = $('note');
  try {
    const pr = await wsPost('/workspaces/archive/preview', { ws: w.id }).catch((e) => ({ ok: false, text: e.message }));
    if (!pr.ok && /^no workspace/.test(pr.text)) return; // already archived elsewhere: the finally refreshes the tabs
    if (!pr.ok) return toast(`archive preview failed: ${pr.text || pr.status}`);
    const pv = pr.json;
    const left = pv && (pv.open || pv.parked) ? ` Its ${pv.open} open and ${pv.parked} parked items stay in its notes folder under workspaces/_archive/ (restore to bring them back).` : '';
    const v = await choose(`ARCHIVE "${w.name}"?`, '',
      'Agents are stopped and the workspace moves to the archive. Branches already merged into main (or empty) and their clean worktrees are removed; committed work stays on the other jarvis/<id> branches, plain workdirs, files ignored by git (.env, node_modules) and logs move with it, and you can restore it any time.' + left,
      [{ value: 'archive', label: 'ARCHIVE' }]);
    if (!v) return;
    // Stays up until the archive ends (note() would hide it after 2.5 s).
    clearTimeout(noteTimer); // a note() timer must not hide it early
    status.textContent = `Archiving ${w.name}…`;
    status.classList.add('show');
    const send = (data) => wsPost('/workspaces/archive', data).catch((e) => ({ ok: false, status: 0, text: e.message }));
    const busy = (r) => r.status === 409 && /^archive in progress/.test(r.text);
    let r = await send({ ws: w.id });
    if (r.status === 409 && !busy(r)) {
      status.classList.remove('show');
      const c = await choose('UNCOMMITTED CHANGES', r.text, "Commit them to each agent's own branch, then archive? To throw changes away instead, delete those agents one by one first.",
        [{ value: 'commit', label: 'COMMIT ALL & ARCHIVE' }]);
      if (!c) return;
      clearTimeout(noteTimer);
      status.textContent = `Archiving ${w.name}…`;
      status.classList.add('show');
      r = await send({ ws: w.id, commit: true });
    }
    if (!r.ok && /^no workspace/.test(r.text)) return; // already archived: nothing to report
    if (!r.ok) return toast(`archive failed: ${r.text || r.status}`);
    dropDrafts(w.id);
    if (WS === w.id) WS = null;
    const n = r.json?.notes;
    if (n?.result === 'collision' || n?.result === 'error') toast(`archived, but the notes folder of ${w.id} was not moved: ${n.error ?? 'workspaces/_archive/' + w.id + ' already exists'}`);
    if (r.json?.kept?.length) toast(`kept, not safe to remove:\n${r.json.kept.join('\n')}`);
  } finally {
    archiving.delete(w.id);
    if (!archiving.size && status.textContent.startsWith('Archiving ')) status.classList.remove('show'); // not a later note()
    refreshTabs();
  }
}

async function deleteArchivedUi(a) {
  const r = await postJson('/workspaces/archived/info', { id: a.id });
  if (!r.ok) return toast(`delete failed: ${await r.text()}`);
  const info = await r.json();
  const lines = [
    `Deleted for good: the event log (graph, chats, board) of ${info.agents} agent(s) and Jarvis.`,
    info.parked.length ? `Deleted for good: plain workdirs ${info.parked.join(', ')}.` : 'No plain workdirs to delete.',
    info.ignored.length ? `Deleted for good: files ignored by git, parked from agent workdirs:\n  ${info.ignored.join('\n  ')}` : 'No parked ignored files to delete.',
    info.branches.length ? `Kept: agent branches in your repos:\n  ${info.branches.join('\n  ')}` : 'No agent branches.',
  ].join('\n\n');
  $('archived').close();
  const v = await choose(`DELETE "${info.name}" PERMANENTLY?`, lines, 'This cannot be undone.', [{ value: 'delete', label: 'DELETE FOREVER', danger: true }]);
  if (!v) return;
  const name = prompt(`Type the workspace name to confirm: ${info.name}`);
  if (name === null) return;
  const d = await wsPost('/workspaces/archived/delete', { id: a.id, name });
  if (!d.ok) return toast(`delete failed: ${d.text}`);
  dropDrafts(a.id);
  refreshTabs();
}

let archivedSig = '', archivedData = [];
const archExpanded = new Set(); // project paths of the open groups; in memory only
const projName = (p) => (p ? p.split('/').filter(Boolean).pop() ?? p : 'no project folder');
function renderArchived(archived) {
  const sig = JSON.stringify(archived);
  if (sig === archivedSig) return; // the 2 s poll must not rebuild the rows: replaceChildren resets the scroll of the open list
  archivedSig = sig;
  archivedData = archived;
  drawArchived();
}
function drawArchived() {
  const list = $('archivedList'), q = $('archSearch').value.trim().toLowerCase(), top = list.scrollTop;
  $('archived').classList.toggle('searching', !!q);
  const groups = new Map();
  for (const a of archivedData) {
    const name = projName(a.project);
    if (q && !a.name.toLowerCase().includes(q) && !name.toLowerCase().includes(q)) continue;
    if (!groups.has(a.project ?? '')) groups.set(a.project ?? '', []);
    groups.get(a.project ?? '').push(a);
  }
  const newest = (items) => items.reduce((m, a) => (a.archivedAt > m ? a.archivedAt : m), '');
  const nodes = [...groups].sort((x, y) => newest(y[1]).localeCompare(newest(x[1])) || projName(x[0]).localeCompare(projName(y[0])) || x[0].localeCompare(y[0])).map(([path, items]) => {
    const open = !!q || archExpanded.has(path), name = projName(path);
    const head = Object.assign(document.createElement('button'), { type: 'button', className: 'agh', title: path || name });
    head.setAttribute('aria-expanded', open);
    if (q) head.setAttribute('aria-disabled', 'true'); // a search shows every match open, so the header does not toggle
    head.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    head.append(Object.assign(document.createElement('span'), { className: 'agn', textContent: name }), Object.assign(document.createElement('span'), { className: 'agc', textContent: items.length }));
    const body = Object.assign(document.createElement('div'), { className: 'agb', hidden: !open });
    head.onclick = () => {
      if ($('archSearch').value.trim()) return; // a search shows every match open
      const now = !archExpanded.has(path);
      now ? archExpanded.add(path) : archExpanded.delete(path);
      head.setAttribute('aria-expanded', now); body.hidden = !now;
    };
    body.append(...items.sort((x, y) => y.archivedAt.localeCompare(x.archivedAt)).map((a) => {
      const row = Object.assign(document.createElement('div'), { className: 'ari' });
      const when = new Date(a.archivedAt).toLocaleString();
      const label = Object.assign(document.createElement('span'), { className: 'arn', textContent: a.name, title: a.name });
      const date = Object.assign(document.createElement('span'), { className: 'ard', textContent: when, title: `archived ${when}` });
      const btn = Object.assign(document.createElement('button'), { textContent: 'RESTORE', style: 'border:1px solid var(--line);padding:6px 12px', onclick: async () => {
        const r = await wsPost('/workspaces/restore', { id: a.id });
        if (!r.ok) return toast(`restore failed: ${r.text}`);
        $('archived').close();
        switchTo(a.id);
      } });
      const del = Object.assign(document.createElement('button'), { textContent: 'DELETE', className: 'danger', style: 'border:1px solid var(--line);padding:6px 12px', onclick: () => deleteArchivedUi(a) });
      row.append(label, date, btn, del);
      return row;
    }));
    const g = Object.assign(document.createElement('div'), { className: 'ag' });
    g.append(head, body);
    return g;
  });
  if (!nodes.length && q) nodes.push(Object.assign(document.createElement('div'), { className: 'are', textContent: `No archived workspace matches "${$('archSearch').value.trim()}".` }));
  list.replaceChildren(...nodes);
  list.scrollTop = top;
}
$('archSearch').oninput = drawArchived;
function openArchived() { // a query from the last visit must not hide rows
  $('archSearch').value = '';
  drawArchived();
  $('archived').showModal();
}

function switchTo(id) {
  $('tip').hidden = true; closeMenu();
  $('pclose').onclick(); // saves the open draft under the old workspace
  WS = id;
  $('dinput').value = '';
  $('dinput').oninput();
  try { localStorage.setItem('jarvis.ws', id); } catch {}
  userView = false;
  connect();
  openLoading();
  refreshTabs();
}
const dropAgents = () => { agents.forEach((a, id) => { if (id !== ARBITER) { a.g.remove(); a.link.remove(); } }); agents.clear(); };
// The chat opens at once on a switch, with a placeholder: the snapshot may take seconds when the server is busy, and `ready` shows the real log. The old workspace's agents are dropped here, the snapshot replaces the placeholder (onopen clears it).
function openLoading() {
  dropAgents();
  agents.set(ARBITER, { agent: { id: ARBITER, name: 'Jarvis', status: 'idle', task: '', cwd: '' }, g: $('core'), log: [{ cls: 'meta', text: 'loading…' }], loaded: true });
  replaying = true;
  select(ARBITER);
}

// New workspace dialog: themed dropdowns. Folder fields are editable comboboxes over the recent lists, model and effort are
// selects; the real <select> stays hidden as the value holder, so the form code reads .value as before.
const shortPath = (p, max = 34) => { // keep head and tail, ellipsis in the middle: /home/…/last/segments
  if (p.length <= max) return p;
  const segs = p.split('/'), n = p.startsWith('/') ? 2 : 1, head = segs.slice(0, n).join('/');
  let tail = segs.pop();
  while (segs.length > n && (head + '/…/' + segs[segs.length - 1] + '/' + tail).length <= max) tail = segs.pop() + '/' + tail;
  return segs.length > n ? head + '/…/' + tail : head + '/…/' + tail;
};
function dropdown(root, { items, pick, current, editable }) { // items(): [{value, label?}]; pick(value); current(): selected value
  const ul = root.querySelector('ul'), ctl = root.querySelector(editable ? 'input' : '.ddb');
  let shown = [], act = -1;
  ctl.setAttribute('role', 'combobox'); ctl.setAttribute('aria-haspopup', 'listbox'); ctl.setAttribute('aria-expanded', 'false'); ul.setAttribute('role', 'listbox');
  ul.id ||= ctl.id + '-list'; ctl.setAttribute('aria-controls', ul.id);
  if (editable) ctl.setAttribute('aria-autocomplete', 'list');
  const close = () => { ul.hidden = true; ctl.setAttribute('aria-expanded', 'false'); ctl.removeAttribute('aria-activedescendant'); };
  const mark = (i) => {
    act = i;
    [...ul.children].forEach((li, j) => li.classList.toggle('on', j === i));
    const li = ul.children[i];
    if (li) { ctl.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); } else ctl.removeAttribute('aria-activedescendant');
  };
  const open = (filter = '') => {
    const f = filter.toLowerCase(), cur = current();
    shown = items().filter((it) => !f || it.value.toLowerCase().includes(f));
    if (editable && shown.length === 1 && shown[0].value === filter) shown = []; // the typed value is already the only match
    ul.replaceChildren(...shown.map((it, i) => {
      const li = document.createElement('li');
      li.id = `${ul.id}-${i}`; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(it.value === cur));
      li.textContent = it.label ?? shortPath(it.value); li.title = it.value;
      li.onmousedown = (e) => { e.preventDefault(); choose(i); };
      li.onmousemove = () => act !== i && mark(i);
      return li;
    }));
    if (!shown.length) return close();
    ul.hidden = false; ctl.setAttribute('aria-expanded', 'true');
    const sel = shown.findIndex((it) => it.value === cur);
    mark(editable ? -1 : Math.max(sel, 0));
  };
  const choose = (i) => { if (shown[i]) pick(shown[i].value); close(); };
  const move = (d) => { if (ul.hidden) return open(); mark((act + d + shown.length) % shown.length); };
  ctl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Escape' && !ul.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Enter' && !ul.hidden && act >= 0) { e.preventDefault(); choose(act); }
    else if (!editable && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); ul.hidden ? open() : choose(act); }
    else if (!editable && e.key.length === 1 && !e.ctrlKey && !e.metaKey) { // type-ahead: jump to the next entry starting with the letter
      if (ul.hidden) open();
      const k = e.key.toLowerCase(), at = shown.findIndex((it, i) => i > act && (it.label ?? it.value).toLowerCase().startsWith(k));
      mark(at >= 0 ? at : shown.findIndex((it) => (it.label ?? it.value).toLowerCase().startsWith(k)));
    } else if (e.key === 'Tab') close();
  });
  ctl.addEventListener('blur', close);
  if (editable) {
    ctl.addEventListener('input', () => open(ctl.value));
    root.querySelector('.chev').addEventListener('mousedown', (e) => { e.preventDefault(); ctl.focus(); ul.hidden ? open() : close(); });
  } else ctl.addEventListener('mousedown', (e) => { e.preventDefault(); ctl.focus(); ul.hidden ? open() : close(); });
  return { close };
}
const syncShort = (input) => { // blurred long path: show head and tail instead of a cut-off start
  const box = input.closest('.cb'), v = input.value, s = shortPath(v, 40);
  box.querySelector('.short').textContent = s; box.classList.toggle('shortened', s !== v); input.title = v;
};
for (const [id, list] of [['wsProject', 'recentProject'], ['wsNotes', 'recentNotes']]) {
  const input = $(id);
  dropdown(input.closest('.cb'), { editable: true, items: () => [...$(list).children].map((o) => ({ value: o.value })), current: () => input.value, pick: (v) => { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); } });
  input.addEventListener('input', () => syncShort(input));
}
for (const id of ['wsModel', 'wsEffort', 'wsConn']) {
  const sel = $(id), btn = $(id + 'Btn'), paint = () => { btn.textContent = sel.selectedOptions[0].textContent; };
  dropdown(btn.closest('.dd'), { items: () => [...sel.options].map((o) => ({ value: o.value, label: o.textContent })), current: () => sel.value, pick: (v) => { sel.value = v; paint(); } });
  btn.setAttribute('aria-labelledby', `${btn.parentElement.parentElement.querySelector('label').id ||= id + 'Lbl'} ${id}Btn`);
  paint();
}
const hintNotes = () => { $('notesHint').hidden = !prefilled || $('wsNotes').value !== prefilled; };
const syncNewWs = () => { syncShort($('wsProject')); syncShort($('wsNotes')); hintNotes(); };
$('wsNotes').addEventListener('input', hintNotes);

// Recent folders, newest first. No prefill of the datalists: the browser filters a datalist by the typed text, so a filled input would hide the rest.
let projectNotes = {}, prefilled = ''; // notes folder per project; the value we filled in, so a manual edit is never overwritten
async function openNewWs() {
  try {
    const recent = await (await fetch('/recent')).json();
    for (const [id, k] of [['recentProject', 'project'], ['recentNotes', 'notes']]) $(id).replaceChildren(...recent[k].map((p) => Object.assign(document.createElement('option'), { value: p })));
    projectNotes = recent.projectNotes ?? {}; prefilled = '';
  } catch {}
  await loadConnections(); // local and quick: the dropdown is complete before the dialog opens, so a pick cannot be reset under the user
  syncNewWs();
  $('wsCeil').placeholder = `default (${ceilingDefault > 0 ? ceilingDefault : 'none'})`;
  ceilShow($('wsCeil'), $('wsCeilErr'));
  $('newws').showModal();
}

let prefillSeq = 0; // the server normalizes the typed path; only the newest answer counts
$('wsProject').addEventListener('input', async () => {
  const q = $('wsProject').value.trim(), seq = ++prefillSeq;
  let n = '';
  if (q) try { n = (await (await fetch(`/recent?project=${encodeURIComponent(q)}`)).json()).projectNote ?? ''; } catch {}
  if (seq !== prefillSeq) return;
  const cur = $('wsNotes').value;
  if (cur === prefilled || !cur) { $('wsNotes').value = prefilled = n; syncShort($('wsNotes')); } // no history clears an auto-prefill, a typed value stays
  hintNotes();
});
$('emptyNew').onclick = openNewWs;
$('emptyArchive').onclick = openArchived;
$('newwsForm').onsubmit = async (ev) => {
  if (ev.submitter?.value !== 'ok') return;
  const c = ceilText($('wsCeil').value);
  if (c.err) { ev.preventDefault(); ceilShow($('wsCeil'), $('wsCeilErr'), c.err); return $('wsCeil').focus(); }
  const r = await postJson('/workspaces', { ceiling: c.v, name: $('wsName').value.trim(), project: $('wsProject').value.trim(), notes: $('wsNotes').value.trim(), model: $('wsModel').value, effort: $('wsEffort').value, connectionId: $('wsConn').value });
  if (!r.ok) return toast(`create failed: ${await r.text()}`);
  $('wsName').value = $('wsProject').value = $('wsNotes').value = $('wsCeil').value = ''; prefilled = ''; syncNewWs();
  switchTo((await r.json()).id);
};

// Anthropic service health: one global stream, separate from the per-workspace one.
new EventSource('/health').onmessage = (m) => {
  const h = JSON.parse(m.data);
  $('health').className = h.level;
  const l = h.local;
  const mine = l ? `Your Claude: ${l.ok ? 'ok' : l.kind} ${Math.round((Date.now() - l.at) / 60000)} min ago, ${l.latencyMs ? `, ${(l.latencyMs / 1000).toFixed(1)} s` : ''}` : 'Your Claude: no run recorded yet';
  $('health').title = [mine, `Anthropic status: ${h.description}`, ...h.incidents, `checked ${new Date(h.checked).toLocaleTimeString()}`].join('\n');
};

function connect() {
  es?.close();
  panelMap.clear(); panelStatus.clear(); rowSeen.clear(); hotRows.clear(); $('panels').replaceChildren(); $('asks').replaceChildren(); // the old workspace's blocks must not show until the new snapshot arrives
  const mine = es = new EventSource(`/events?ws=${encodeURIComponent(WS)}`);
  es.onopen = () => {
    $('conn').textContent = 'LINK ONLINE';
    // Snapshot is replayed on every connect, so start clean.
    dropAgents();
    $('asks').replaceChildren();
    panelMap.clear(); panelStatus.clear(); rowSeen.clear(); hotRows.clear(); $('panels').replaceChildren();
    replaying = true;
  };
  es.onmessage = (m) => { if (es !== mine) return; const e = JSON.parse(m.data); curPos = e.pos ?? 0; handlers[e.type]?.(e); };
  es.onerror = () => { $('conn').textContent = 'LINK LOST · RETRYING'; };
}

function toast(text) {
  $('toastText').textContent = text;
  $('toast').classList.add('show');
}
// Error toasts stay until dismissed, so the text can be read and copied.
document.querySelectorAll('.dlg-x').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('toastClose').onclick = () => { document.activeElement?.blur(); $('toast').classList.remove('show'); };

// Brief non-blocking status (success); errors use toast().
let noteTimer;
function note(text) {
  const n = $('note');
  n.textContent = text;
  n.classList.add('show');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => n.classList.remove('show'), 2500);
}

async function post(path, data) {
  const r = await postJson(path, { ws: WS, ...data }).catch((e) => e);
  if (r instanceof Error) return toast(`${path.slice(1)} failed: ${r.message}`), false;
  if (r.ok) return true;
  if (r.status === 409 && path === '/delete') askDirty(data.id, await r.text(), r.headers.get('x-can-commit') === 'true');
  else toast(`${path.slice(1)} failed: ${(await r.text()) || r.status}`);
  return false;
}

let sending = false; // a second Enter while /send is in flight would send the text twice
$('direct').onsubmit = async (ev) => {
  ev.preventDefault();
  const text = $('dinput').value.trim();
  if ($('dinput').readOnly || sending) return;
  const id = selected, key = `${WS}/${id}`;
  if (text && id) {
    sending = true;
    try { if (!await post('/send', { id, text })) return; } finally { sending = false; }
    if (key !== draftKey()) { if (drafts[key]?.trim() === text) { delete drafts[key]; saveJson('jarvis.drafts', drafts); } return; } // moved on: the sent text must not come back as a draft
    if ($('dinput').value.trim() !== text) return; // the user kept typing: that text is theirs
  }
  $('dinput').value = '';
  $('dinput').oninput();
  setDraft('');
};
$('dinput').ondblclick = () => { const t = $('dinput'); if (t.readOnly) { unlocked = `${WS}/${selected}`; t.readOnly = false; t.placeholder = 'Message the agent directly…  (Enter to send, Shift+Enter for new line)'; } };
$('dinput').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('direct').requestSubmit(); } };
$('dinput').oninput = () => { const t = $('dinput'); t.style.height = 'auto'; if (t.value) t.style.height = t.scrollHeight + 'px'; }; // empty: skip, a wrapped placeholder would inflate scrollHeight
$('pclose').onclick = () => { document.activeElement?.blur(); $('panel').classList.remove('open'); document.body.classList.remove('panel-open'); setDraft(); selected = null; markSelected(null); };
$('pstop').onclick = () => selected && post('/stop', { id: selected });
$('pcompact').onclick = () => selected && post('/compact', { id: selected });
$('preset').onclick = () => selected === ARBITER && confirm(wsNotes.has(WS)
  ? (wsLive.has(WS) ? 'Save state to notes, then reset the arbiter?' : 'The arbiter has no live session, so it cannot save to the notes first. Reset anyway?')
  : 'No notes folder. Only a short summary survives (agents, last message, pending messages). Decisions from the chat are lost. Use Compact to keep detail. Reset anyway?') && post('/reset', {});
// Modal with a list of choices; resolves to the chosen value, or '' on cancel.
function choose(title, text, question, choices) {
  $('choiceTitle').textContent = title;
  $('choiceText').textContent = text;
  $('choiceText').hidden = !text;
  $('choiceQuestion').textContent = question;
  $('choiceButtons').replaceChildren(...[...choices, { value: '', label: 'CANCEL' }].map((c) =>
    Object.assign(document.createElement('button'), { value: c.value, textContent: c.label, className: c.danger ? 'danger' : '' })));
  $('choice').returnValue = '';
  $('choice').showModal();
  return new Promise((r) => { $('choice').onclose = () => r($('choice').returnValue); });
}

// canCommit comes from the server: only uncommitted changes can be committed; ignored files and plain workdirs can only be discarded.
async function askDirty(id, text, canCommit) {
  const discard = { value: 'discard', label: 'DISCARD & DELETE', danger: true };
  const v = canCommit
    ? await choose('UNCOMMITTED CHANGES', text, "Commit changes to the agent's branch before deleting, or discard them? Files ignored by git cannot be committed and are deleted either way.",
      [{ value: 'commit', label: 'COMMIT & DELETE' }, discard])
    : agents.get(id)?.agent.repo
      ? await choose('FILES IGNORED BY GIT', text, 'Git does not keep these files, so they cannot be committed. Delete them with the agent?', [discard])
      : await choose('FILES OUTSIDE GIT', text, 'This workdir is not in git, so there is no branch to commit to. Delete its files?', [discard]);
  if (v) post('/delete', { id, dirty: v });
}
// Picks one value of `key` for an agent and sends it to /config; the current one is ticked.
async function pickConfig(id, key, question, values, cur) {
  const v = await choose(key.toUpperCase(), '', question, values.map((x) => ({ value: x, label: x === cur ? `${x.toUpperCase()} ✓` : x.toUpperCase() })));
  if (v) post('/config', { id, [key]: v });
}
const pickModel = (id) => pickConfig(id, 'model', `Model for ${nameOf(id)}. A running session switches right away.`, ['haiku', 'sonnet', 'opus'], agents.get(id)?.agent.model);
const pickEffort = (id) => pickConfig(id, 'effort', `Reasoning effort for ${nameOf(id)}. Higher is slower and pricier.`, ['low', 'medium', 'high', 'xhigh', 'max'], agents.get(id)?.agent.effort ?? 'medium');
function deleteAgentUi(id) {
  if (confirm(`Delete ${id}? Its session stops and its workdir is removed. If it has uncommitted changes or files git does not keep, you will be asked what to do with them. The jarvis/<id> branch is kept.`)) post('/delete', { id });
}
$('pdelete').onclick = () => selected && deleteAgentUi(selected);
$('core').onclick = (ev) => { if (!ev.target.closest('#coreBadge')) select(ARBITER); };
$('coreBadge').onclick = () => toggleJarvis();
$('core').oncontextmenu = (ev) => menu(ev, [
  ['Open log', () => select(ARBITER)],
  ['Model…', () => pickModel(ARBITER)],
  ['Effort…', () => pickEffort(ARBITER)],
  ...(idleShown().length ? [['Hide idle agents', hideIdle]] : []),
  ...(anyHidden() ? [['Show all agents', showAll]] : []),
  ['Stop all agents', () => stopAllWs(WS)],
]);
$('core').onkeydown = (e) => { if (e.key === 'Enter') select(ARBITER); };
document.onkeydown = (e) => {
  if (e.key === 'Escape') { if (!document.querySelector('dialog[open]')) $('pclose').onclick(); } // an open dialog takes the Esc itself (the browser closes it); the chat behind it stays
  // With the panel closed, Enter or / brings back the arbiter chat.
  else if ((e.key === 'Enter' || e.key === '/') && WS && !selected && !e.target.closest('input, textarea, dialog') && !(e.key === 'Enter' && e.target.closest('button'))) { e.preventDefault(); select(ARBITER); }
};

// ---- voice input: the server records the default microphone (pw-record) between POST /voice/start and /voice/stop, transcribes it and the text is sent at once to the agent selected at press time (JARVIS_VOICE_AUTOSEND=0: text at the caret instead, never sent). The browser never touches the microphone. ----
// The button is hidden unless the server reports voice.
let rec = null; // {starting: true, cancelled?} while /voice/start is in flight, then {id, key, to, timer, poll, busy}
const MIC_TAP_MS = 400, MIC_AWAY_PX = 60; // a release sooner than MIC_TAP_MS after the press is a tap (cancel); a pointer further than MIC_AWAY_PX from the button is in the cancel state
function micIdle() { $('mic').className = ''; $('mic').style.removeProperty('--lvl'); $('direct').classList.remove('vbar'); }
// The strip that replaces SEND while recording or transcribing.
function micPaint() {
  const r = rec, away = !!(r && !r.starting && !r.busy && held?.away), bar = $('recbar');
  $('mic').classList.toggle('away', away);
  $('direct').classList.toggle('vbar', !!r && !r.starting);
  bar.className = r?.busy ? 'wait' : away ? 'away' : '';
  const bit = (t, h) => { bar.replaceChildren(Object.assign(document.createElement('b'), { textContent: t }), ' ', Object.assign(document.createElement('span'), { textContent: h })); };
  if (r?.busy) bit(r.discard ? 'discarding…' : 'transcribing…', r.discard ? '' : 'Esc discards');
  else if (r && !r.starting) { const s = Math.floor((Date.now() - r.t0) / 1000); bit(`${away ? '✕' : '●'} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, away ? 'release cancels' : 'release sends'); }
}
const micCall = async (path, body = {}) => { // the server answers 409 to a second start, 500 when pw-record is missing or silent
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text()) || r.status);
  return r;
};
const micDrop = (r) => { clearTimeout(r.timer); clearTimeout(r.poll); clearInterval(r.clock); };
function micCancel() {
  const r = rec; if (!r || r.busy) return; // while it transcribes the text is on its way: Esc and blur leave it alone
  if (r.starting) return void (r.cancelled = true); // micStart cancels the recording when /voice/start returns; rec stays set until then, so a new press cannot hit a 409
  rec = null; micIdle(); micDrop(r);
  micCall('/voice/cancel', { id: r.id }).catch(() => {});
}
async function micStart() {
  if (!WS || !selected || rec) return;
  const key = draftKey(), to = { ws: WS, id: selected }, me = rec = { starting: true }; // set before the await: a second start or Esc while the recorder opens sees it
  let id;
  try { ({ id } = await (await micCall('/voice/start')).json()); }
  catch (e) { rec = null; return me.cancelled || toast(`Microphone unavailable: ${e.message}`); }
  if (me.cancelled) { rec = null; return void micCall('/voice/cancel', { id }).catch(() => {}); } // released or cancelled while it started
  const r = rec = { id, key, to, busy: false, t0: Date.now(), clock: setInterval(() => micPaint(), 250), timer: setTimeout(() => { held = null; micFinish(); }, voiceMaxS * 1000) };
  let fails = 0;
  const tick = async () => { // the meter, and the keep-alive: the server drops a recording nobody polls. One request at a time.
    let j;
    try { j = await (await micCall('/voice/level', { id })).json(); fails = 0; } catch { j = ++fails >= 3 ? { recording: false } : undefined; }
    if (rec !== r || r.busy) return;
    if (j && !j.recording) { // the server ended it (lease, restart, another tab): do not stay red
      held = null; rec = null; micIdle(); micDrop(r);
      return toast('Recording stopped');
    }
    if (j) $('mic').style.setProperty('--lvl', j.level);
    r.poll = setTimeout(tick, 100);
  };
  r.poll = setTimeout(tick, 100);
  $('mic').className = 'rec'; micPaint();
}
async function micFinish() {
  const r = rec; if (!r || r.starting || r.busy) return;
  micDrop(r);
  r.busy = true;
  $('mic').className = 'busy'; micPaint();
  const draft = (r.key === draftKey() ? $('dinput').value : drafts[r.key] ?? '').trim(); // what stood in the box when recording stopped: it goes ahead of the transcript, text typed later does not
  try {
    const { text } = await (await micCall('/voice/stop', { id: r.id })).json();
    if (r.discard) return; // Esc while it transcribed: the sidecar finished, the text is dropped
    if (!text.trim()) toast('No speech recognized');
    else if (voiceAutosend) { // the agent selected at press time, draft first; the draft stays untouched unless the message could not be sent
      if (guarded(r.to)) { toast('Agent is guarded: double-click its input to unlock, then talk'); micInsert(r.key, text.trim()); }
      else if (!await post('/send', { ...r.to, text: draft ? `${draft}\n\n${text.trim()}` : text.trim() })) micInsert(r.key, text.trim());
      else if (draft) { // sent with the transcript: clear the box like a normal send, minus any text typed after it
        if (r.key !== draftKey()) { if (drafts[r.key]?.trim() === draft) { delete drafts[r.key]; saveJson('jarvis.drafts', drafts); } }
        else if ($('dinput').value.trimStart().startsWith(draft)) { $('dinput').value = $('dinput').value.trimStart().slice(draft.length).trimStart(); $('dinput').oninput(); setDraft(); } // keep only what was typed after the sent draft
      }
    }
    else micInsert(r.key, text.trim());
  } catch (e) { if (!r.discard) toast(`voice failed: ${e.message}`); }
  finally { if (rec === r) { rec = null; micIdle(); } }
}
function micInsert(key, text) {
  const t = $('dinput');
  if (key !== draftKey()) { drafts[key] = drafts[key] ? `${drafts[key]} ${text}` : text; return saveJson('jarvis.drafts', drafts); } // the user moved on: the text joins that draft
  const v = t.value, a = t.selectionStart ?? v.length, b = t.selectionEnd ?? v.length;
  const pre = v.slice(0, a), ins = (pre && !/\s$/.test(pre) ? ' ' : '') + text + (v.slice(b) && !/^\s/.test(v.slice(b)) ? ' ' : '');
  t.value = pre + ins + v.slice(b);
  t.selectionStart = t.selectionEnd = pre.length + ins.length;
  t.oninput(); setDraft(); t.focus();
}
// Push-to-talk: `held` is the input that started the recording ({codes} for keys, {ptr} for the pointer); its release stops it.
let held = null, pressAt = 0, unlocked = null; // unlocked: `ws/id` of the agent whose guard the double-click lifted (select() clears it)
const guarded = (to) => to.id !== ARBITER && unlocked !== `${to.ws}/${to.id}`; // same rule as the readOnly input: only Jarvis takes user messages without the double-click
function micPress(h) {
  if (rec || held || !WS) return;
  if (!selected) select(ARBITER);
  if (guarded({ ws: WS, id: selected })) return toast(`Works for ${nameOf(parentOf(selected)) ?? parentOf(selected)}: double-click the input to unlock, then talk`);
  held = h; pressAt = performance.now(); micStart();
}
function micRelease() {
  if (!held) return; const away = held.away; held = null;
  if (!rec || rec.busy) return; // nothing running, or already transcribing
  if (away) micCancel(); // released while dragged away from the button
  else if (performance.now() - pressAt < MIC_TAP_MS) { micCancel(); toast('Hold to talk'); } // a tap: no request, no error
  else if (rec.starting) micCancel(); // released before the recorder opened
  else micFinish();
}
const mic = $('mic');
mic.onpointerdown = (e) => {
  if (e.button !== 0 || rec || held) return;
  e.preventDefault(); mic.setPointerCapture(e.pointerId); micPress({ ptr: e.pointerId });
};
mic.onpointerup = mic.onpointercancel = mic.onlostpointercapture = (e) => { if (held?.ptr === e.pointerId) micRelease(); };
mic.onpointermove = (e) => { // pointer capture keeps these coming outside the button; pointerleave would not
  if (held?.ptr !== e.pointerId) return;
  const b = mic.getBoundingClientRect(), away = Math.hypot(Math.max(b.left - e.clientX, 0, e.clientX - b.right), Math.max(b.top - e.clientY, 0, e.clientY - b.bottom)) > MIC_AWAY_PX;
  if (away !== !!held.away) { held.away = away; micPaint(); }
};
mic.oncontextmenu = (e) => e.preventDefault();
// Autosend sends at once, so losing the window cancels instead of sending a partial clip.
addEventListener('blur', () => { if (!voiceAutosend) return micRelease(); if (held) { held = null; micCancel(); } });
// Capture phase: runs before the document handler, so Escape cancels a recording instead of closing the panel.
addEventListener('keydown', (e) => {
  if (held?.mod && !e[held.mod]) micRelease(); // the modifier went up without a keyup reaching us (IME, focus change)
  if (document.querySelector('dialog[open]')) return; // a dialog owns the keys: Esc closes it, Alt+V does nothing
  if (e.key === 'Escape' && rec) { e.stopImmediatePropagation(); held = null; if (rec.busy) { rec.discard = true; micPaint(); } else micCancel(); }
  else if (mic.hidden) return;
  else {
    const alt = e.altKey && e.code === 'KeyV' && !e.ctrlKey && !e.metaKey, ctrl = e.ctrlKey && e.code === 'Space' && e.target === $('dinput');
    if (!alt && !ctrl) return;
    e.preventDefault();
    if (!e.repeat) micPress({ mod: alt ? 'altKey' : 'ctrlKey', codes: alt ? ['KeyV', 'AltLeft', 'AltRight'] : ['Space', 'ControlLeft', 'ControlRight'] });
  }
}, true);
addEventListener('keyup', (e) => { if (held?.codes?.includes(e.code) || (held?.mod && !e[held.mod])) micRelease(); }, true);

// ---- pan, zoom, drag ----
const svg = $('view');
const vb = { ...HOME };
const applyVB = () => svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
const toWorld = (ev) => {
  const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(svg.getScreenCTM().inverse());
  return { x: p.x, y: p.y };
};

// Drag a node; a press without movement still counts as a click.
function draggable(g, id) {
  g.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    if (ev.button) return; // right-click opens the menu; selecting here would refit the map under it
    const a = agents.get(id), start = toWorld(ev), p0 = { ...(a.p ?? { x: 0, y: 0 }) };
    let moved = false;
    g.setPointerCapture(ev.pointerId);
    const move = (e) => {
      const w = toWorld(e), dx = w.x - start.x, dy = w.y - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      g.classList.add('dragging');
      a.p = { x: p0.x + dx, y: p0.y + dy };
      a.pinned = true;
      layout();
    };
    const up = () => {
      g.removeEventListener('pointermove', move);
      g.classList.remove('dragging');
      if (moved) savePos(id, a.p);
      else select(id);
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up, { once: true });
  });
}

svg.addEventListener('pointerdown', (ev) => {
  if (ev.button || ev.target.closest('#core')) return;
  const start = toWorld(ev);
  svg.setPointerCapture(ev.pointerId);
  svg.classList.add('panning');
  const move = (e) => {
    const w = toWorld(e);
    vb.x -= w.x - start.x;
    vb.y -= w.y - start.y;
    userView = true;
    applyVB();
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', () => { svg.removeEventListener('pointermove', move); svg.classList.remove('panning'); }, { once: true });
});

svg.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const w = toWorld(ev), k = Math.exp(ev.deltaY * 0.0015);
  const nw = Math.min(Math.max(vb.w * k, 400), 4000), f = nw / vb.w;
  vb.x = w.x - (w.x - vb.x) * f;
  vb.y = w.y - (w.y - vb.y) * f;
  vb.w = nw;
  vb.h *= f;
  userView = true;
  applyVB();
}, { passive: false });

// Window or panel resize: refit, or keep the user's zoom and center while matching the new shape.
new ResizeObserver(() => {
  if (!userView) return layout();
  const cx = vb.x + vb.w / 2;
  vb.w = vb.h * screenAspect();
  vb.x = cx - vb.w / 2;
  applyVB();
}).observe(svg);

svg.addEventListener('dblclick', (ev) => {
  if (ev.target.closest('.node, #core')) return;
  userView = false;
  agents.forEach((a) => { a.pinned = false; });
  try { localStorage.removeItem(posKey()); } catch {}
  layout();
});

// Panel geometry: drag the edges to resize, the header to move; remembered across reloads, double-click resets.
const PANEL_MIN_W = 440; // the header row of the arbiter (JARVIS, VIEW, COMPACT, RESET, close) and the input row fit on one line; a narrower window overlays the panel at the window width (CSS) instead of squeezing it
const PANEL0 = { w: 440, x: 16, t: 56, b: 16 }; // t clears LINK and the DRAG hint
let panelBox = { ...PANEL0, ...loadJson('jarvis.panel') };
function setPanel(p) {
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const w = clamp(p.w, PANEL_MIN_W, innerWidth - 240), t = clamp(p.t, 0, innerHeight - p.b - 200);
  panelBox = { w, t, x: clamp(p.x, 0, innerWidth - w), b: clamp(p.b, 0, innerHeight - t - 200) };
  for (const k in panelBox) document.documentElement.style.setProperty(`--panel-${k}`, `${Math.round(panelBox[k])}px`);
}
setPanel(panelBox);
addEventListener('resize', () => setPanel(panelBox));
function panelDrag(el, apply) {
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button || ev.target.closest('button')) return;
    ev.preventDefault();
    const p0 = { ...panelBox }, x0 = ev.clientX, y0 = ev.clientY;
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    const move = (e) => setPanel({ ...p0, ...apply(p0, e.clientX - x0, e.clientY - y0) });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => {
      el.removeEventListener('pointermove', move);
      el.classList.remove('dragging');
      saveJson('jarvis.panel', panelBox);
    }, { once: true });
  });
  el.addEventListener('dblclick', (ev) => {
    if (ev.target.closest('button')) return;
    setPanel(PANEL0);
    try { localStorage.removeItem('jarvis.panel'); } catch {}
  });
}
panelDrag($('pgrip'), (p, dx) => ({ w: p.w - dx }));
panelDrag($('pgripT'), (p, dx, dy) => ({ t: p.t + dy }));
panelDrag($('pgripB'), (p, dx, dy) => ({ b: p.b - dy }));
panelDrag($('pgripR'), (p, dx) => { dx = Math.min(Math.max(dx, PANEL_MIN_W - p.w), p.x, Math.max(PANEL_MIN_W, innerWidth - 240) - p.w); return { w: p.w + dx, x: p.x - dx }; }); // the left edge stays put
// Moving keeps the height: the vertical shift is limited by the free space above and below.
panelDrag($('panel').querySelector('header'), (p, dx, dy) => {
  dy = Math.min(Math.max(dy, -p.t), p.b);
  return { x: p.x - dx, t: p.t + dy, b: p.b - dy };
});

// Log filters, per agent. An agent without its own setting inherits from its parent, up to the arbiter.
const VIEW = [
  ['user', 'Inputs (your messages, tasks from the parent)', true],
  ['report', 'Reports from sub-agents', false],
  ['outgoing', 'Messages sent to agents', true],
  ['tool', 'Tool calls', false],
  ['note', 'Board notes', true],
  ['cost', 'Cost', true],
  ['ts', 'Timestamps', false],
];
const VIEW_DEFAULT = 'jarvis.view.default'; // global, all workspaces; below every per-agent setting
const viewKey = () => `jarvis.view.${WS}`;
const viewAll = () => loadJson(viewKey());
const saveView = (v) => saveJson(viewKey(), v);
const parentOf = (id) => (id === ARBITER ? null : agents.get(id)?.agent.parentId ?? ARBITER);
function shown(id, k, all = viewAll()) {
  for (let cur = id; cur; cur = parentOf(cur)) if (all[cur]?.[k] !== undefined) return all[cur][k];
  return loadJson(VIEW_DEFAULT)[k] ?? VIEW.find((v) => v[0] === k)[2];
}
function applyView() {
  if (!selected) return;
  const all = viewAll();
  for (const [k] of VIEW) $('log').classList.toggle(`hide-${k}`, !shown(selected, k, all));
}
function renderViewMenu() {
  const id = selected, all = viewAll(), own = all[id] ?? {};
  const rows = VIEW.map(([k, label]) => {
    const l = document.createElement('label');
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: shown(id, k, all) });
    c.onchange = () => {
      const v = viewAll();
      v[id] = { ...v[id], [k]: c.checked };
      saveView(v);
      applyView();
      renderViewMenu();
    };
    l.append(c, label);
    if (own[k] === undefined && id !== ARBITER) l.append(Object.assign(document.createElement('small'), { textContent: 'inherited', style: 'opacity:.5' }));
    return l;
  });
  const head = Object.assign(document.createElement('div'), { textContent: id === ARBITER ? 'Jarvis (agents inherit this)' : `${agents.get(id)?.agent.name ?? id}`, style: 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding-bottom:4px' });
  const reset = Object.keys(own).length && id !== ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: 'RESET TO INHERITED', style: 'border:1px solid var(--line);padding:4px 10px;margin-top:6px', onclick: () => { const v = viewAll(); delete v[id]; saveView(v); applyView(); renderViewMenu(); } })]
    : [];
  const saved = loadJson(VIEW_DEFAULT), same = VIEW.every(([k]) => saved[k] === shown(id, k, all));
  const setDefault = id === ARBITER
    ? [Object.assign(document.createElement('button'), { textContent: same ? '✓ DEFAULT FOR ALL WORKSPACES' : 'USE AS DEFAULT FOR ALL WORKSPACES', disabled: same, style: `border:1px solid var(--line);padding:4px 10px;margin-top:6px;${same ? 'opacity:.5' : ''}`, onclick: () => { saveJson(VIEW_DEFAULT, Object.fromEntries(VIEW.map(([k]) => [k, shown(id, k)]))); renderViewMenu(); } })]
    : [];
  const pr = id === ARBITER && panelMap.size ? [h('div', '', 'Panels', ), ...[...panelMap.values()].map((p) => {
    const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !loadJson(panelUiKey())[p.panel.panelId]?.hidden });
    c.onchange = () => { setPanelUi(p.panel.panelId, { hidden: !c.checked }); renderPanels(); };
    return h('label', '', c, p.panel.title);
  })] : [];
  if (pr.length) pr[0].style.cssText = 'font-size:12px;letter-spacing:.15em;color:var(--cyan-dim);padding:6px 0 0';
  $('viewMenu').replaceChildren(head, ...rows, ...pr, ...reset, ...setDefault);
}
$('pview').onclick = () => { renderViewMenu(); $('viewMenu').classList.toggle('open'); };
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#viewMenu, #pview')) $('viewMenu').classList.remove('open'); });

// ---- panels: live blocks pinned at the top of the arbiter chat. A kind is one PANEL_KINDS entry; the server seam knows nothing of kinds. ----
// Kind: { rank, summary(data, status) -> string, render(el, data, status, act, ctx), buttons?, collapsed?, stale? }. act(action, args) posts /panels/action. All text goes through textContent.
const panelMap = new Map(), panelStatus = new Map(); // panelId -> { panel, status, el, ... } / latest panel_status
const rowSeen = new Map(), hotRows = new Set(); // job row key -> { state, t, fresh, turned } (last state change); `key@changeTime` of rows that failed live under a manual order
let pdrag = null; // job row being dragged: re-rendering mid-drag would drop it
let jobSrcList = [], jobSrcAt = 0; // approved, changed and pending job sources from /job-sources, and when they were fetched
let jobSrcTimer = 0;
const jobSrcSoon = () => { jobSrcTimer ||= setTimeout(() => { jobSrcTimer = 0; loadJobSources(); }, Math.max(0, 2000 - (Date.now() - jobSrcAt))); }; // a row the server cannot poll means a job source changed or lost approval: no event says so, look now
async function loadJobSources() {
  jobSrcAt = Date.now();
  try {
    const r = await fetch('/job-sources'); if (!r.ok) return;
    const j = await r.json(); jobSrcList = (Array.isArray(j) ? j : j.jobSources ?? []).filter((p) => p?.name);
  } catch { return; }
  if ($('job-sources').open) renderJobSources();
  schedulePanels();
}
const panelUiKey = () => `jarvis.panels.${WS}`; // { [panelId]: { collapsed?, hidden?, order? } }, a browser preference like folded agents
function setPanelUi(id, patch) {
  const all = loadJson(panelUiKey()), v = { ...all[id], ...patch };
  for (const k in v) if (v[k] === undefined || (k === 'hidden' && !v[k])) delete v[k];
  all[id] = v;
  saveJson(panelUiKey(), all);
}
const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null && k !== false)); return e; };
const hm = (iso) => { const t = typeof iso === 'number' ? iso : Date.parse(iso); return Number.isFinite(t) ? fmtTs(t) : ''; };
const fmtDur = (ms) => { if (ms >= 0 && ms < 60000) return `0m ${String(Math.floor(ms / 1000)).padStart(2, '0')}s`; const m = Math.max(0, Math.floor(ms / 60000)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const tickDur = (s) => { const a = Date.parse(s.dataset.s), b = s.dataset.f ? Date.parse(s.dataset.f) : Date.now(); if (Number.isFinite(a) && Number.isFinite(b)) s.textContent = fmtDur(b - a); };
let durTick = 0; // seconds show under a minute: those tick every second, the rest every 30 s
setInterval(() => { durTick++; document.querySelectorAll('#panels .dur').forEach((s) => { if (!s.dataset.f && (durTick % 30 === 0 || s.textContent.startsWith('0m'))) tickDur(s); }); }, 1000);
const pnBtn = (label, fn, aria = label) => { const b = h('button', 'pn-btn', label); b.type = 'button'; b.setAttribute('aria-label', aria); b.dataset.fk = `b:${aria}`; b.onclick = fn; return b; };

const JOB_END = new Set(['done', 'failed', 'stopped']), JOB_STATES = new Set(['queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'unknown']);
const jobRows = (data) => (Array.isArray(data?.rows) ? data.rows : []).map((r) => (r && r.source === undefined && r.provider !== undefined ? { ...r, source: r.provider } : r)).filter((r) => !r?.parent); // `provider` is the field of older logs; a run watched for a pipeline item shows in that pipeline's panel
const watchedRun = (source, ref) => { const j = [...panelMap.values()].find((p) => p.panel.kind === 'jobs'); return (Array.isArray(j?.panel.data?.rows) ? j.panel.data.rows : []).find((r) => r?.parent && r.source === source && r.id === ref); };
const jobKey = (r) => `${r.source}:${r.id}`;
const jobSrcLabel = (n) => jobSrcList.find((p) => p.name === n)?.label || n; // manifests have no label field today: the id
// Job sources that cannot be trusted right now: a failed poll, or files changed since approval. Rows of those are dimmed and sort as "needs attention".
function jobStale(data, status) {
  const det = Array.isArray(status?.detail) ? status.detail : [], bad = new Map(det.filter((d) => d?.ok === false).map((d) => [d.source, d]));
  const used = new Set(jobRows(data).map((r) => r.source));
  const changed = new Set(jobSrcList.filter((p) => p.status === 'changed' && used.has(p.name)).map((p) => p.name));
  const marked = new Map(jobRows(data).filter((r) => r.stale && !bad.has(r.source) && !changed.has(r.source)).map((r) => [r.source, r.stale])); // the server marks rows it cannot poll (disabled, not approved)
  return { bad, changed, marked, all: status?.ok === false && !bad.size };
}
const jobSev = (r, st) => (r.state === 'failed' ? 0 : r.pending ? 2 : st.all || r.stale || st.bad.has(r.source) || st.changed.has(r.source) || r.error || r.state === 'waiting' || r.state === 'unknown' ? 1 : r.state === 'running' || r.state === 'queued' ? 2 : 3);
function jobChangeTime(r) {
  const k = jobKey(r);
  let s = rowSeen.get(k);
  if (!s || s.state !== r.state) rowSeen.set(k, s = { turned: !!s, state: r.state, t: Date.parse(r.changedAt) || (replaying ? Date.parse(r.finishedAt) || Date.parse(r.startedAt) || 0 : Date.now()), fresh: !replaying });
  return Date.parse(r.changedAt) || s.t;
}
// Severity sort, newest change first, stable between polls (the time is kept per state, a tick of the clock moves nothing). A manual order wins; rows not in it go on top.
function jobOrder(rows, st, order) {
  const sev = [...rows].sort((a, b) => jobSev(a, st) - jobSev(b, st) || jobChangeTime(b) - jobChangeTime(a) || (jobKey(a) < jobKey(b) ? -1 : 1));
  if (!order?.length) return sev;
  const idx = new Map(order.map((k, i) => [k, i]));
  return [...sev.filter((r) => !idx.has(jobKey(r))), ...rows.filter((r) => idx.has(jobKey(r))).sort((a, b) => idx.get(jobKey(a)) - idx.get(jobKey(b)))];
}
// The progress of a job: a bar of at most 20 segments and the count, or the count alone without a total. Also used by pipeline items for the run they wait on.
function progCell(pr) {
  if (!pr || !Number.isFinite(pr.done)) return null;
  if (!(Number.isFinite(pr.total) && pr.total > 0)) return h('span', 'prog', h('span', 'cnt', String(pr.done)));
  const n = pr.total <= 20 ? pr.total : 20, on = pr.total <= 20 ? pr.done : Math.round((pr.done / pr.total) * 20);
  const bar = h('span', 'bar', ...Array.from({ length: n }, (_, i) => h('i', i < on ? 'on' : '')));
  bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuenow', pr.done); bar.setAttribute('aria-valuemax', pr.total); bar.setAttribute('aria-label', 'Progress');
  return h('span', 'prog', bar, h('span', 'cnt', `${pr.done}/${pr.total}`));
}
function jobRow(r, o) {
  const state = JOB_STATES.has(r.state) ? r.state : 'unknown', end = JOB_END.has(state), t = jobChangeTime(r);
  const li = h('li', `jr st-${state}${o.stale ? ' stale' : ''}${o.hot ? ' hot' : ''}${rowSeen.get(o.key)?.fresh && Date.now() - t < 1500 ? ' chg' : ''}`);
  li.dataset.key = o.key; li.draggable = true;
  li.title = [state, Date.parse(r.startedAt) ? `started ${fmtTs(Date.parse(r.startedAt))}` : ''].filter(Boolean).join(' · ');
  const sid = r.id; // the id shows once: under the label, or as the label when there is none; CSS cuts it with an ellipsis at the end of a narrow column
  let idEl;
  if (/^https?:\/\//i.test(r.link ?? '')) { idEl = h('a', '', sid); Object.assign(idEl, { href: r.link, target: '_blank', rel: 'noopener noreferrer' }); idEl.dataset.fk = `a:${o.key}`; }
  else idEl = h('span', 'id', sid);
  idEl.title = r.id;
  const label = r.label || '';
  const l1 = h('div', 'l1', h('span', 'lab', label || idEl), o.multi && h('span', 'job-source', r.source));
  if (Date.parse(r.startedAt) && (!end || Date.parse(r.finishedAt))) {
    const d = h('span', 'dur'); d.dataset.s = r.startedAt; if (end) d.dataset.f = r.finishedAt; tickDur(d); l1.append(d);
  }
  if (end && !r.source.startsWith('@')) { const x = h('button', 'x xg', '×'); x.type = 'button'; x.setAttribute('aria-label', `Remove ${r.label || r.id}`); x.dataset.fk = `x:${o.key}`; x.onclick = () => o.act('unwatch', { ids: [r.id], source: r.source }); l1.append(x); }
  const l2 = h('div', 'l2');
  if (label) l2.append(idEl);
  if (r.step) l2.append(h('span', 'step', r.step));
  if (r.detail) l2.append(h('span', 'det', r.detail));
  l2.append(progCell(r.progress) ?? '');
  if (Number.isFinite(r.costUsd)) {
    const at = typeof r.asOf === 'string' ? r.asOf : r.asOf?.costUsd ?? r.asOf?.cost;
    l2.append(h('span', 'cost', `$${r.costUsd.toFixed(2)}`, hm(at) && h('span', 'asof', ` (as of ${hm(at)})`)));
  }
  if (r.error) l2.append(h('span', 'err', r.error));
  if (r.stale) l2.append(h('span', 'det sw', r.stale));
  li.append(h('span', 'dgrip', '⋮⋮'), l1, l2);
  li.querySelector('.dgrip').setAttribute('aria-hidden', 'true');
  return li;
}

const PANEL_KINDS = {
  jobs: {
    rank: 10,
    summary(data, status) {
      const rows = jobRows(data), n = (f) => rows.filter(f).length, st = jobStale(data, status);
      const parts = [[n((r) => r.state === 'running' || r.state === 'queued'), 'running'], [n((r) => r.state === 'waiting'), 'waiting'], [n((r) => r.state === 'failed'), 'failed'], [n((r) => r.pending), 'checking'], [n((r) => r.state === 'unknown' && !r.pending), 'unknown'], [n((r) => r.state === 'done' || r.state === 'stopped'), 'done']].filter(([c]) => c).map(([c, l]) => `${c} ${l}`);
      if (st.bad.size || st.all || st.changed.size || st.marked.size) parts.push('stale');
      return parts.join(' · ') || 'no jobs';
    },
    meta(data, status) { // job source name (when exactly one) and the last check time, shown while expanded
      const names = new Set([...jobRows(data).map((r) => r.source), ...(Array.isArray(status?.detail) ? status.detail.map((d) => d?.source) : [])].filter(Boolean));
      return [names.size === 1 && [...names][0], hm(status?.at) && `checked ${hm(status.at)}`].filter(Boolean).join(' · ');
    },
    collapsed: (data) => !jobRows(data).some((r) => !JOB_END.has(r.state) || r.state === 'failed'), // anything running, waiting or failed keeps it open
    stale(data, status) { const s = jobStale(data, status); return !!(s.bad.size || s.all || s.changed.size || s.marked.size); },
    buttons(data, status, act, ctx) {
      return [
        !ctx.collapsed && ctx.ui.order?.length && pnBtn('Reset order', () => { hotRows.clear(); ctx.setUi({ order: undefined }); ctx.rerender(); }),
        pnBtn('↻', () => act('refresh'), 'Check now'),
        !ctx.collapsed && jobRows(data).some((r) => JOB_END.has(r.state) && !r.source.startsWith('@')) && pnBtn('Clear done', () => act('clear')),
      ].filter(Boolean);
    },
    render(el, data, status, act, ctx) {
      const rows = jobRows(data), st = jobStale(data, status);
      const notes = [];
      for (const [name, d] of st.bad) {
        const needs = [].concat(jobSrcList.find((p) => p.name === name)?.needs ?? []).filter(Boolean);
        notes.push(h('div', 'pn-note', `${name} stale since ${hm(d.at)}${d.error ? `: ${d.error}.` : '.'}${needs.length && ['auth', 'network'].includes(d.errorKind) ? ` Needs: ${needs.join(', ')}.` : ''}`));
      }
      for (const [name, why] of st.marked) notes.push(h('div', 'pn-note', `${name}: ${why}`));
      if (st.all) notes.push(h('div', 'pn-note', `Check failed${status.error ? `: ${status.error}` : ''}`));
      for (const name of st.changed) { const n = h('div', 'pn-note', `${name} files changed.`); n.append(pnBtn('Approve again', () => openJobSources())); notes.push(n); }
      if (!status && !replaying && rows.length) notes.push(h('div', 'pn-note', 'Not checked since restart'));
      const keys = () => ordered.map(jobKey), ordered = jobOrder(rows, st, ctx.ui.order);
      // One sub-tab per job source when there are several. Rows are only filtered: the order, the drop keys and CLEAR DONE stay panel-wide.
      const rowNames = new Set(rows.map((r) => r.source)), approved = new Set(jobSrcList.filter((p) => p.status === 'approved').map((p) => p.name));
      const added = arr(ctx.ui.added).filter((n) => !jobSrcList.length || approved.has(n) || rowNames.has(n)); // a job source that lost approval or is gone drops out (not before /job-sources has loaded)
      const names = [...new Set([...rowNames, ...added])].sort(), saved = arr(ctx.ui.tabOrder).filter((n) => names.includes(n)), jobSrcs = [...saved, ...names.filter((n) => !saved.includes(n))], tabbed = jobSrcs.length > 1;
      // Closing a tab only hides it (`closedTabs`): the job source is still polled and watched. `added` = tabs of approved job sources without rows here, opened with "+".
      const hid = arr(ctx.ui.closedTabs).filter((n) => jobSrcs.includes(n)), vis = jobSrcs.filter((n) => !hid.includes(n)).length ? jobSrcs.filter((n) => !hid.includes(n)) : jobSrcs; // never nothing visible
      const sel = vis.includes(ctx.ui.tab) ? ctx.ui.tab : vis[0];
      let shown = ordered, host = el;
      const last = (n) => Math.max(0, ...rows.filter((r) => r.source === n).map((r) => Date.parse(r.changedAt) || 0)); // newest server-stamped state change of that job source (no local clock: it would beat `seen` on every reload)
      const seen = Object.fromEntries(jobSrcs.filter((n) => ctx.ui.seen?.[n] !== undefined).map((n) => [n, ctx.ui.seen[n]])); // job sources that are gone drop out
      for (const n of jobSrcs) if (seen[n] === undefined || n === sel) seen[n] = last(n); // first sight and the open tab count as seen, also in the single-job-source view
      const patch = {};
      $('tip').hidden = true; // the redraw replaces the "+" a tip may belong to
      if (jobSrcs.length && JSON.stringify(seen) !== JSON.stringify(ctx.ui.seen ?? {})) patch.seen = seen;
      if (ctx.ui.tabOrder && JSON.stringify(jobSrcs) !== JSON.stringify(arr(ctx.ui.tabOrder))) patch.tabOrder = jobSrcs; // vanished job sources drop out, new ones sit at the end
      if (ctx.ui.closedTabs && JSON.stringify(hid) !== JSON.stringify(ctx.ui.closedTabs)) patch.closedTabs = hid;
      if (ctx.ui.added && JSON.stringify(added) !== JSON.stringify(ctx.ui.added)) patch.added = added;
      if (tabbed && sel !== ctx.ui.tab) patch.tab = sel; // the saved tab is gone: keep what is shown
      if (Object.keys(patch).length) ctx.setUi(patch);
      if (tabbed) {
        const pick = (n) => { ctx.setUi({ tab: n, seen: { ...seen, [n]: last(n) } }); ctx.rerender(); };
        const bar = h('div', 'jt-bar'), tl = h('div', 'jt-tabs'); tl.setAttribute('role', 'tablist'); tl.setAttribute('aria-label', 'Job sources');
        tl.addEventListener('wheel', (ev) => { if (!ev.deltaY || tl.scrollWidth <= tl.clientWidth) return; ev.preventDefault(); tl.scrollLeft += ev.deltaY; }, { passive: false }); // the strip has no scrollbar: the wheel scrolls it sideways like the workspace tabs
        const closeTab = (n) => {
          if (vis.length < 2) return;
          const i = vis.indexOf(n), next = n === sel ? vis[i + 1] ?? vis[i - 1] : sel; // the neighbour takes over; an unseen change in the closed tab stays unseen (the "+" keeps its dot) until it is opened again
          ctx.setUi({ closedTabs: [...hid, n], tab: next, seen: { ...seen, [next]: last(next) } }); ctx.rerender();
        };
        const tabMenu = (ev, n) => menu(ev, [vis.length < 2 ? ['Close tab (last one)', null, false, 'The last open tab cannot be closed'] : ['Close tab', () => { closeTab(n); el.querySelector('.jt.on')?.focus(); }]]);
        for (const n of vis) {
          const mine = rows.filter((r) => r.source === n), nf = mine.filter((r) => r.state === 'failed').length, nr = mine.filter((r) => r.state === 'running' || r.state === 'queued').length;
          const hot = n !== sel && last(n) > (ctx.ui.seen?.[n] ?? Infinity);
          const b = h('button', `jt${n === sel ? ' on' : ''}${hot ? ' chg' : ''}`, h('span', 'jt-n', jobSrcLabel(n)), nf > 0 && h('span', 'jt-f', `✕${nf}`), nr > 0 && h('span', 'jt-r', `▶${nr}`));
          b.type = 'button'; b.dataset.fk = `t:${n}`; b.dataset.tab = n; b.id = `jt-${jobSrcs.indexOf(n)}`; b.setAttribute('aria-controls', 'jt-panel');
          b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(n === sel)); b.tabIndex = n === sel ? 0 : -1;
          b.setAttribute('aria-label', `${jobSrcLabel(n)}${nf ? `, ${nf} failed` : ''}${nr ? `, ${nr} running` : ''}${hot ? ', changed' : ''}`);
          b.onclick = () => pick(n);
          const move = (ks, from, to) => { const o = ks.filter((k) => k !== from); o.splice(to, 0, from); return o; };
          b.draggable = true; // a drag is no click: the open tab stays as it is
          b.ondragstart = (ev) => { pdrag = { key: n, panelId: ctx.panelId, tab: true }; ev.dataTransfer.setData('text/plain', n); ev.dataTransfer.effectAllowed = 'move'; };
          b.ondragover = (ev) => {
            if (!pdrag?.tab || pdrag.panelId !== ctx.panelId || pdrag.key === n) return;
            ev.preventDefault(); bar.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
            b.classList.add(ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2 ? 'drop-after' : 'drop-before');
          };
          b.ondrop = (ev) => {
            ev.preventDefault();
            if (!pdrag?.tab || pdrag.key === n) return;
            const from = pdrag.key, o = jobSrcs.filter((k) => k !== from), after = ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2;
            o.splice(o.indexOf(n) + (after ? 1 : 0), 0, from);
            pdrag = null; ctx.setUi({ tabOrder: o }); ctx.rerender();
          };
          b.ondragend = () => { pdrag = null; ctx.rerender(); };
          b.oncontextmenu = (ev) => tabMenu(ev, n);
          b.onkeydown = (ev) => {
            if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) { const r = b.getBoundingClientRect(); tabMenu({ preventDefault() { ev.preventDefault(); }, stopPropagation() {}, clientX: r.left, clientY: r.bottom }, n); return; }
            if (ev.key === 'Delete') { ev.preventDefault(); closeTab(n); el.querySelector('.jt.on')?.focus(); return; }
            if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { // Alt+Arrow moves the tab among the visible ones, focus stays on it
              ev.preventDefault();
              const i = vis.indexOf(n), j = i + (ev.key === 'ArrowLeft' ? -1 : 1);
              if (j < 0 || j >= vis.length) return;
              ctx.setUi({ tabOrder: move(jobSrcs, n, jobSrcs.indexOf(vis[j])) }); ctx.rerender(); el.querySelector(`[data-tab="${CSS.escape(n)}"]`)?.focus();
              return;
            }
            const i = vis.indexOf(n), j = { ArrowRight: (i + 1) % vis.length, ArrowLeft: (i + vis.length - 1) % vis.length, Home: 0, End: vis.length - 1 }[ev.key];
            if (j === undefined) return;
            ev.preventDefault(); pick(vis[j]); el.querySelector(`[data-tab="${CSS.escape(vis[j])}"]`)?.focus(); // the redraw moved focus off the tab that was pressed: put it on the new one
          };
          tl.append(b);
        }
        // "+" lists approved job sources (and any with rows here) that have no open tab; a dot says a hidden one changed.
        const allow = wsJobSources.get(WS), cands = () => [...new Set([...jobSrcList.filter((p) => p.status === 'approved' && (!allow?.length || allow.includes(p.name))).map((p) => p.name), ...jobSrcs])].filter((n) => !vis.includes(n)).sort();
        const dot = cands().some((n) => hid.includes(n) && last(n) > (ctx.ui.seen?.[n] ?? Infinity)); // same test as `lit` below
        const none = !cands().length, add = h('button', `jt-add${dot ? ' chg' : ''}`, '+'); add.type = 'button'; add.dataset.fk = 'jt-add'; add.setAttribute('aria-haspopup', 'menu');
        const TIP_NONE = 'No other job sources to add. Ask the agent to create one.';
        if (none) { add.setAttribute('aria-disabled', 'true'); add.dataset.tip = TIP_NONE;
          const tipShow = () => { const t = $('tip'), r = add.getBoundingClientRect(); t.textContent = TIP_NONE; t.hidden = false; t.style.left = `${Math.max(8, Math.min(r.right - 230, innerWidth - 238))}px`; t.style.top = `${r.bottom + 6}px`; }, tipHide = () => { $('tip').hidden = true; };
          add.onmouseenter = add.onfocus = tipShow; add.onmouseleave = add.onblur = tipHide; add.setAttribute('aria-label', `Add job source tab. ${TIP_NONE}`); } // aria-disabled keeps it focusable, so the tip shows on focus too; the tip is a fixed `#tip` element, a panel body would clip a CSS one
        else { add.title = 'Add job source tab'; add.setAttribute('aria-label', `Add job source tab${dot ? ', a hidden one changed' : ''}`); }
        const lit = (n) => hid.includes(n) && last(n) > (ctx.ui.seen?.[n] ?? Infinity);
        const addTab = (n) => { ctx.setUi({ closedTabs: hid.filter((x) => x !== n), added: [...new Set([...added, n])], tab: n, seen: { ...seen, [n]: last(n) } }); ctx.rerender(); el.querySelector('.jt.on')?.focus(); };
        add.onclick = async () => {
          if (none) return;
          const r = add.getBoundingClientRect(); await loadJobSources(); // a fresh list: the cached one can be 30 s old
          const cand = cands();
          menu({ preventDefault() {}, stopPropagation() {}, clientX: r.right - 200, clientY: r.bottom }, cand.length ? cand.map((n) => [jobSrcLabel(n) + (lit(n) ? ' ●' : ''), () => addTab(n)]) : [['No other job sources', null, false, 'Approve a job source to add it here']]);
        };
        bar.append(tl, add);
        el.append(bar); // moved below the notes at the end
        shown = ordered.filter((r) => r.source === sel);
        host = h('div', 'jt-panel'); host.id = 'jt-panel'; host.setAttribute('role', 'tabpanel'); host.setAttribute('aria-labelledby', `jt-${jobSrcs.indexOf(sel)}`);
        if (!shown.length) host.append(h('div', 'pn-note jt-empty', `No jobs from ${jobSrcLabel(sel)} yet.`));
      }
      const ul = h('ul', 'pn-list');
      const clear = () => ul.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      const stale = (r) => st.bad.has(r.source) || st.changed.has(r.source) || st.marked.has(r.source) || st.all;
      for (const r of shown) {
        const key = jobKey(r), manual = !!ctx.ui.order?.length, sn = (jobChangeTime(r), rowSeen.get(key));
        if (sn.turned) { sn.turned = false; if (manual && r.state === 'failed' && sn.fresh) hotRows.add(`${key}@${sn.t}`); } // only a live turn to failed, not an old failure seen after a reload
        const li = jobRow(r, { key, multi: false, act, stale: stale(r), hot: manual && r.state === 'failed' && hotRows.has(`${key}@${sn.t}`) });
        if (!sn.shown) { sn.shown = true; if (!replaying && sn.fresh) li.classList.add('new'); }
        li.ondragstart = (ev) => { if (ev.target !== li) return; pdrag = { key, panelId: ctx.panelId }; ev.dataTransfer.setData('text/plain', key); ev.dataTransfer.effectAllowed = 'move'; };
        li.ondragover = (ev) => {
          if (!pdrag || pdrag.tab || pdrag.panelId !== ctx.panelId || pdrag.key === key) return;
          ev.preventDefault(); clear();
          li.classList.add(ev.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2 ? 'drop-after' : 'drop-before');
        };
        li.ondrop = (ev) => {
          ev.preventDefault();
          if (!pdrag || pdrag.tab || pdrag.key === key) return;
          const from = pdrag.key, ks = keys().filter((k) => k !== from), after = ev.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
          ks.splice(ks.indexOf(key) + (after ? 1 : 0), 0, from);
          for (const k of [...hotRows]) if (k.startsWith(`${from}@`)) hotRows.delete(k); // only the dragged row's highlight ends
          pdrag = null;
          ctx.setUi({ order: ks });
          ctx.rerender();
        };
        li.ondragend = () => { pdrag = null; clear(); ctx.rerender(); };
        ul.append(li);
      }
      host.append(ul);
      el.append(...notes, ...(tabbed ? [el.querySelector('.jt-bar'), host] : [ul]));
      colHead(el, ctx, COLS.jobs);
    },
  },
  // One panel per pipeline, beside Jobs. Item lines come from the server (src/pipeline/pipeline.ts panelViews); the run an item waits on is the row the jobs panel holds for it.
  pipeline: {
    rank: 15,
    summary(d) {
      const ended = d.status === 'done' || d.status === 'stopped';
      return [ended ? (d.status === 'done' ? 'done' : 'stopped') : d.status === 'paused' && 'paused', d.inFlight > 0 && `${d.inFlight} in progress`, d.escalated > 0 && `${d.escalated} needs you`,
        d.done > 0 && `${d.done} done`, d.skipped > 0 && `${d.skipped} skipped`, d.queued > 0 && `${d.queued} queued`, d.total > 0 && `${d.total} total`, d.goal !== 'all' && d.goal !== d.total && `goal ${d.goal}`, d.status === 'paused' && d.note && d.note.split('; resume the pipeline')[0]].filter(Boolean).join(' · ');
    },
    collapsed: (d) => d.status === 'done' || d.status === 'stopped' || [...panelMap.values()].filter((p) => p.panel.kind === 'pipeline').length > 1, // several pipelines: all folded until opened
    render(el, d, status, act, ctx) {
      const short = (t, n = 12) => (t.length > n ? `${t.slice(0, n - 1)}…` : t), cell = (cls, ...c) => h('span', cls, ...c);
      // One row in the cells of a job row: ticket (the only link besides the run id), status, retry, steps, agent or run, dim title, time (last). The status bar takes the colour of the matching job state.
      const item = (i) => {
        const run = !i.cut && i.state === 'running' && i.run ? watchedRun(i.run.source, i.run.ref) : null;
        const js = i.cut ? 'unknown' : i.state === 'escalated' ? 'waiting' : i.state === 'done' || i.state === 'skipped' ? 'done' : i.state === 'stopped' ? 'stopped' : run && JOB_STATES.has(run.state) ? run.state : i.queued ? 'queued' : 'running'; // queued: in line at a serial step, amber (the header's `queued` counts list items not added yet)
        const li = h('li', `jr pi st-${js}`); li.dataset.item = i.id; li.dataset.key = `${d.pid}/${i.id}`; li.dataset.state = i.state;
        const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
        let tk;
        if (i.ticket) { tk = i.link ? Object.assign(h('a', '', short(i.ticket, 18)), { href: i.link, target: '_blank', rel: 'noopener noreferrer' }) : cell('', short(i.ticket, 18)); tk.title = i.ticket; if (i.link) tk.dataset.fk = `a:${i.id}`; tk.className = 'ptk'; }
        else tk = Object.assign(h('span', 'ptk ptl', i.title), { title: i.title });
        const status = i.cut ? 'Interrupted by a restart' : i.state === 'escalated' ? 'needs you' : i.state === 'done' || i.state === 'skipped' ? cap(i.state) : i.state === 'stopped' ? `Stopped at ${i.step}`
          : run?.state === 'failed' ? 'Run failed' : i.run ? i.run.source : i.step; // the bar shows the state: the cell names only the step or the watched source
        const st = cell('pst', status), l1 = h('div', 'l1', tk, i.ticket ? Object.assign(cell('pt', i.title), { title: i.title }) : cell('pt')), l2 = h('div', 'l2', st);
        if (i.attempt > 1) l2.append(Object.assign(cell('prt', `retry ${i.attempt}/${i.max}`), { title: `Attempt ${i.attempt} of ${i.max}` }));
        if (run) {
          st.title = `${i.run.source}: run ${i.run.ref}${run.step ? ` · ${run.step}` : ''}`;
          l2.append(progCell(run.progress) ?? '');
          if (Date.parse(run.startedAt)) { const t = h('span', 'dur'); t.dataset.s = run.startedAt; if (run.finishedAt) t.dataset.f = run.finishedAt; tickDur(t); l1.append(t); }
          const sid = i.run.ref, ln = /^https?:\/\//i.test(run.link ?? '') ? run.link : '';
          const ref = ln ? Object.assign(h('a', '', sid), { href: ln, target: '_blank', rel: 'noopener noreferrer' }) : h('span', '', sid);
          ref.title = `${i.run.source}: run ${i.run.ref}`; if (ln) ref.dataset.fk = `r:${i.id}`;
          const who = cell('pwho', ref); if (run.srcLabel && run.srcLabel !== i.title && run.srcLabel !== run.watchLabel) who.append(Object.assign(h('span', 'plab', run.srcLabel), { title: run.srcLabel })); l2.append(who);
          if (run.state === 'failed' && run.error) l2.append(cell('err', run.error));
        } else if (i.state === 'running' && !i.cut && i.agent && agents.has(i.agent)) { const b = h('button', 'pa', i.agent); b.type = 'button'; b.dataset.fk = `g:${i.id}`; b.title = `Open agent ${i.agent}`; b.onclick = () => select(i.agent); l2.append(cell('pwho', b)); }
        li.append(l1, l2);
        if (i.reason) li.append(h('div', 'pneed', i.reason));
        return li;
      };
      if (!d.items.length && !d.finishedCount) { el.append(h('div', 'pn-empty', d.status === 'done' || d.status === 'stopped' ? 'No items.' : 'No items yet. Pipeline is idle.')); return; }
      const ul = h('ul', 'pn-list pi-list'); ul.setAttribute('aria-label', `Pipeline ${d.pid}`);
      ul.append(...d.items.map(item)); // the server sends the escalated ones first
      if (ul.children.length) el.append(ul);
      if (d.finishedCount) {
        const open = !!ctx.ui.doneOpen, b = h('button', 'pd', `${open ? '▾' : '▸'} ${d.skipped > 0 ? `${d.finishedCount} finished (${d.done} done, ${d.skipped} skipped)` : `${d.finishedCount} done`}`); b.type = 'button'; b.dataset.fk = 'done'; b.setAttribute('aria-expanded', String(open));
        b.onclick = () => { ctx.setUi({ doneOpen: !open }); ctx.rerender(); };
        el.append(b);
        if (open) { const dl = h('ul', 'pn-list pi-list'); dl.append(...d.finished.map(item)); if (d.finishedCount > d.finished.length) dl.append(h('li', 'pn-empty', `${d.finishedCount - d.finished.length} older not shown`)); el.append(dl); }
      }
      colHead(el, ctx, COLS.pipeline);
    },
  },
  checklist: {
    rank: 20,
    summary(data) {
      const it = Array.isArray(data?.items) ? data.items : [], open = it.filter((i) => i.kind !== 'done'), you = open.filter((i) => i.you).length;
      return open.length ? `${open.length} open${you ? ` · ${you} for you` : ''}` : `all done (${it.length})`;
    },
    collapsed: (data) => !(Array.isArray(data?.items) ? data.items : []).some((i) => i.kind !== 'done'),
    render(el, data) {
      const it = (Array.isArray(data?.items) ? data.items : []).map((i, n) => [i, n]).sort(([a, x], [b, y]) => ((a.kind === 'done') - (b.kind === 'done')) || (!!b.you && a.kind !== 'done') - (!!a.you && b.kind !== 'done') || x - y).map(([i]) => i);
      const ul = h('ul', 'pn-list');
      ul.setAttribute('aria-label', 'Open items');
      const MARK = { done: ['✓', 'done'], parked: ['~', 'parked'] };
      for (const i of it) {
        const [mk, word] = MARK[i.kind] ?? ['☐', 'open'], li = h('li', `ci st-${i.kind}`);
        const m = h('span', 'mk', mk); m.setAttribute('role', 'img'); m.setAttribute('aria-label', word);
        li.setAttribute('aria-label', `${i.text}${i.you ? ' (for you)' : ''}`);
        if (i.check) li.title = i.check;
        li.append(...[m, i.you && h('span', 'you', 'you'), h('span', 'txt', i.text), i.reason && h('span', 'why', i.reason)].filter(Boolean));
        ul.append(li);
      }
      el.append(ul);
    },
  },
};
const UNKNOWN_KIND = { rank: 90, summary: () => '', render: (el) => el.append(h('div', 'pn-note', 'This Jarvis version cannot show this panel')) };
const kindOf = (p) => PANEL_KINDS[p.panel.kind] ?? UNKNOWN_KIND;
const statusSig = (s) => s && [s.ok, s.error, s.at && fmtTs(s.at), s.detail?.map?.((d) => [d.source, d.ok, d.error, d.errorKind, d.at && fmtTs(d.at)])];

// Counts in colour as in the mockup: running and open counts, and the whole failed part. The text stays the plain summary.
function sumParts(sum) {
  return sum.split(' · ').flatMap((t, i) => {
    const m = /^(\d+)( running| failed| open)(.*)$/.exec(t), n = m?.[2].trim();
    return [i ? ' · ' : null, !m ? t : n === 'failed' ? h('span', 'sc-failed', t) : [h('span', `sc-${n}`, m[1]), m[2] + m[3]]].flat();
  });
}
// Drag the bottom edge to set the body height (one row .. 60% of the window); double-click returns to content height. Kept per panel with the other panel prefs.
function gripBody(p) {
  const id = () => p.panel.panelId;
  p.grip.addEventListener('pointerdown', (ev) => {
    if (ev.button) return;
    ev.preventDefault();
    const h0 = p.body.getBoundingClientRect().height, y0 = ev.clientY, lo = p.body.querySelector('li:not(.ch)')?.offsetHeight ?? 32;
    let h = h0;
    p.grip.setPointerCapture(ev.pointerId);
    p.grip.classList.add('dragging'); p.el.classList.add('dragging');
    const move = (e) => { h = Math.round(Math.max(h0 + e.clientY - y0, lo)); p.body.style.height = `${h}px`; const st = $('panels'), ex = st.scrollHeight - st.clientHeight; if (ex > 0) { h = Math.max(h - ex, lo); p.body.style.height = `${h}px`; } };
    p.grip.addEventListener('pointermove', move);
    const end = () => { p.grip.removeEventListener('pointermove', move); p.grip.removeEventListener('pointerup', end); p.grip.removeEventListener('lostpointercapture', end); p.grip.classList.remove('dragging'); p.el.classList.remove('dragging'); h = Math.round(p.body.getBoundingClientRect().height); setPanelUi(id(), { h }); p.sig = ''; };
    p.grip.addEventListener('pointerup', end); p.grip.addEventListener('lostpointercapture', end);
  });
  p.grip.addEventListener('dblclick', () => { setPanelUi(id(), { h: undefined }); p.sig = ''; p.body.style.height = ''; });
}
// One column system for every panel with a grid (the first track also holds the row's 13px left padding, ROW_PAD, so a width is the column's own whatever place it has): a panel kind lists its columns in default order as { key, v: CSS variable of its grid track, def: the track's default width, label: header text, pin: stays last and cannot be moved }. Each column gets a handle on its track's right edge (wide layout), also a column without cells (its track is 0 wide, the handle then sits 6px right of the previous one so both stay reachable); a drag sets the track width for all rows, double-click resets. Widths are kept per panel in localStorage `jarvis.cols.<workspace>.<panelId>` as { key: px }, the order of the columns in `jarvis.colorder.<workspace>.<panelId>` as [key] (all by column name). Reordering: the header row (colHead) shows one label per column, dragging a label moves the whole column; colsApply writes the track list (`--tracks`) and each column's number (`--g-<key>`) on the panel body, the CSS of the cells reads them.
const COLS = {
  jobs: [{ key: 'name', v: '--col-name', def: '207px', label: 'Job', essential: true, cell: '.jr .lab' }, { key: 'jobSource', v: '--col-job-source', def: 'auto', label: 'Source', cell: '.jr .job-source' }, { key: 'id', v: '--col-id', def: 'auto', label: 'Id', cell: '.jr .l2 > .id, .jr .l2 > a' }, { key: 'step', v: '--col-step', def: 'max-content', label: 'Step', cell: '.jr .step' }, { key: 'det', v: '--col-det', def: '1fr', label: 'Detail', cell: '.jr .det:not(.sw)' }, { key: 'prog', v: '--col-prog', def: 'auto', label: 'Progress', cell: '.jr .prog' }, { key: 'dur', v: '--col-dur', def: 'auto', label: 'Time', cell: '.jr .dur' }, { key: 'cost', v: '--col-cost', def: 'auto', label: 'Cost', cell: '.jr .cost' }, { key: 'x', v: '--col-x', def: 'auto', pin: true }],
  pipeline: [{ key: 'ticket', v: '--col-ticket', def: 'max-content', label: 'Ticket', essential: true, cell: '.pi .ptk' }, { key: 'status', v: '--col-status', def: 'max-content', label: 'Status', cell: '.pi .pst' }, { key: 'retry', v: '--col-retry', def: 'auto', label: 'Retry', cell: '.pi .prt' }, { key: 'prog', v: '--col-prog', def: 'auto', label: 'Steps', cell: '.pi .prog' }, { key: 'who', v: '--col-who', def: 'auto', label: 'Agent / run', cell: '.pi .pwho' }, { key: 'title', v: '--col-title', def: '1fr', label: 'Title', cell: '.pi .pt' }, { key: 'dur', v: '--col-dur', def: 'auto', label: 'Time', cell: '.pi .dur' }],
};
const ROW_PAD = 13;
const colsKey = (id) => `jarvis.cols.${WS}.${id}`, colsOrderKey = (id) => `jarvis.colorder.${WS}.${id}`;
const colsLoad = (id) => { const o = loadJson(colsKey(id)); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; }; // junk in storage reads as no widths
const colsOk = (w) => typeof w === 'number' && Number.isFinite(w) && w >= 0;
const colsSaved = (id) => { const o = loadJson(colsOrderKey(id)); return Array.isArray(o) ? o : []; }; // junk reads as the default order
// The column keys in track order: the saved names that are still columns (twice or unknown: ignored), then the others in default order; a pinned column stays last.
const colsOrder = (cols, saved) => { const mv = cols.filter((c) => !c.pin).map((c) => c.key), got = [...new Set(saved)].filter((k) => mv.includes(k)); return [...got, ...mv.filter((k) => !got.includes(k)), ...cols.filter((c) => c.pin).map((c) => c.key)]; };
const colsOrderSave = (id, ord, cols) => { try { ord.join() === colsOrder(cols, []).join() ? localStorage.removeItem(colsOrderKey(id)) : localStorage.setItem(colsOrderKey(id), JSON.stringify(ord)); } catch {} };
// Hidden columns: the names a user hid with the columns button, per panel in `jarvis.colhidden.<workspace>.<panelId>` as [key]. Unknown names, pinned and essential columns are ignored (a column never hides the row's identity or its cross), junk reads as nothing hidden.
const colsHidKey = (id) => `jarvis.colhidden.${WS}.${id}`;
const colsDef = new Map(); // panel id -> the empty columns of a pipeline panel nobody has touched yet (set by updateBlock): hidden until the user makes a choice
const colsTouched = (id) => { try { return colsHidKey(id) in localStorage; } catch { return false; } }; // a hidden-columns key is saved, whatever it holds (even [] or junk): the user's choice, it replaces the default and Reset has something to remove
const colsHidden = (cols, id) => { let raw = null; try { raw = localStorage.getItem(colsHidKey(id)); } catch {} const o = raw === null ? [...(colsDef.get(id) ?? [])] : loadJson(colsHidKey(id)); return new Set(Array.isArray(o) ? o.filter((k) => cols.some((c) => c.key === k && !c.pin && !c.essential)) : []); };
const colsHiddenSave = (id, set) => { try { localStorage.setItem(colsHidKey(id), JSON.stringify([...set])); } catch {} };
const colsShown = (cols, id) => { const hid = colsHidden(cols, id); return colsOrder(cols, colsSaved(id)).filter((k) => !hid.has(k)); }; // the keys that have a track, in order
// The hiding CSS comes from the same `cell` selectors the popover uses to find an empty column; wide layout only, the narrow layout shows every column.
document.head.append(Object.assign(document.createElement('style'), { textContent: `@container (min-width: 640px) { ${Object.values(COLS).flat().filter((c) => c.cell).map((c) => `.pn-body[data-hide~="${c.key}"] :is(${c.cell}) { display: none; }`).join(' ')} }` }));
// Where an extra 1fr track goes (index in the visible order) when no visible column is flexible (the 1fr column hidden, or given a width by the user): the freed width then stays in it, so an empty `auto` column keeps 0 width. It sits before a pinned column, else last; -1 when a column is flexible.
const colsFill = (cols, ord, id) => { const by = (k) => cols.find((c) => c.key === k), saved = colsLoad(id); if (ord.some((k) => by(k).def === '1fr' && !colsOk(saved[k]))) return -1; const i = ord.findIndex((k) => by(k).pin); return i < 0 ? ord.length : i; };
const colsTrackOf = (cols, ord, key, id) => { const i = ord.indexOf(key), f = colsFill(cols, ord, id); return i >= 0 && f >= 0 && i >= f ? i + 1 : i; }; // the track index of a column (-1: hidden)
function colsApply(body, cols, saved, id) {
  const ord = colsShown(cols, id), hid = colsHidden(cols, id), by = (k) => cols.find((c) => c.key === k), span = cols.some((c) => c.pin) ? '1 / -2' : '1 / -1';
  hid.forEach((k) => { body.style.removeProperty(by(k).v); body.style.setProperty(`--g-${k}`, span); }); // a hidden column has no track: its cells are display: none, the detail column's error line then spans the row up to the pinned cross
  if (hid.size) body.dataset.hide = [...hid].join(' '); else delete body.dataset.hide;
  const tracks = ord.map((k, i) => { const { v, def } = by(k), pad = i ? 0 : ROW_PAD; if (colsOk(saved[k])) body.style.setProperty(v, `${saved[k] + pad}px`); else body.style.removeProperty(v); return `minmax(0, var(${v}, ${/^\d+px$/.test(def) ? `${parseFloat(def) + pad}px` : def}))`; }), fill = colsFill(cols, ord, id);
  if (fill >= 0) tracks.splice(fill, 0, 'minmax(0, 1fr)');
  body.style.setProperty('--tracks', tracks.join(' '));
  ord.forEach((k) => body.style.setProperty(`--g-${k}`, String(colsTrackOf(cols, ord, k, id) + 1)));
}
// The header row of a panel's first grid list (when it has rows): one label per movable column, in track order. Press a label and move to drag its column: a line shows where it lands, release drops it, Escape cancels; Alt+Arrow moves it a place, double-click restores the default order. `ctx.rerender` redraws the panel.
let cdrag = null; // the column being dragged ({ id: panel, key }), so a redraw mid-drag keeps its label marked
function colHead(el, ctx, cols) {
  const list = el.querySelector('.pn-list'), id = ctx.panelId;
  if (!list?.querySelector(':scope > li.jr')) return;
  const ord = colsOrder(cols, colsSaved(id)), hid = colsHidden(cols, id), movable = ord.filter((k) => !cols.find((c) => c.key === k).pin);
  const put = (key, before) => { const o = ord.filter((k) => k !== key); o.splice(before ? o.indexOf(before) : o.length - (ord.length - movable.length), 0, key); colsOrderSave(id, o, cols); ctx.rerender(); }; // before: the column it goes in front of, none = last of the movable ones
  const head = h('li', 'ch'); head.setAttribute('role', 'presentation');
  for (const key of movable.filter((k) => !hid.has(k))) { // a hidden column has no label: it is not a drag or drop target
    const { label } = cols.find((c) => c.key === key), c = h('span', `chc${cdrag?.id === id && cdrag.key === key ? ' dragging' : ''}`, label);
    c.setAttribute('role', 'button'); c.dataset.col = key; c.dataset.fk = `ch:${key}`; c.tabIndex = 0; c.style.gridColumn = `var(--g-${key})`;
    c.title = 'Drag to move the column · Alt+←/→ moves it · double-click restores the default order'; c.setAttribute('aria-label', `Column ${label}. Drag or press Alt+Left or Alt+Right to move it`);
    c.addEventListener('dblclick', () => { colsOrderSave(id, colsOrder(cols, []), cols); ctx.rerender(); });
    c.addEventListener('keydown', (ev) => { // a column with no cells is 0 wide: Alt+Arrow steps over it
      const d = ev.altKey && { ArrowLeft: -1, ArrowRight: 1 }[ev.key]; if (!d) return;
      const vis = [...head.querySelectorAll('.chc')].filter((x) => x.offsetWidth).map((x) => x.dataset.col), t = vis[vis.indexOf(key) + d];
      ev.preventDefault(); // also at the ends: Alt+Arrow is browser Back/Forward
      if (t === undefined) return;
      const o = ord.filter((k) => k !== key); put(key, d < 0 ? t : o[o.indexOf(t) + 1]);
    });
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button) return;
      const wrap = list.closest('.pn-wrap'), x0 = ev.clientX; let on = false, bar = null, to = null;
      const cells = () => [...wrap.querySelectorAll('.ch > .chc')].filter((x) => x.offsetWidth);
      const move = (e) => {
        if (!on && Math.abs(e.clientX - x0) < 4) return;
        if (!on) { on = true; cdrag = { id, key }; wrap.querySelector(`.chc[data-col="${CSS.escape(key)}"]`)?.classList.add('dragging'); bar = h('div', 'pn-cd'); wrap.append(bar); }
        const cs = cells(), next = cs.find((x) => x.dataset.col !== key && e.clientX < x.getBoundingClientRect().left + x.offsetWidth / 2), edge = next ? next.getBoundingClientRect().left : cs.at(-1)?.getBoundingClientRect().right ?? 0;
        to = next?.dataset.col ?? null; bar.style.left = `${Math.round(edge - wrap.getBoundingClientRect().left)}px`;
      };
      const end = (e, drop = e.type === 'pointerup') => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); removeEventListener('keydown', esc, true);
        bar?.remove(); wrap.querySelector('.chc.dragging')?.classList.remove('dragging');
        if (!on) return;
        cdrag = null;
        if (drop) put(key, to); else ctx.rerender();
      };
      const esc = (e) => { if (e.key === 'Escape' && on) { e.stopPropagation(); end(e, false); } }; // capture phase: the page's own Escape (leave the agent) must not also fire
      addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end); addEventListener('keydown', esc, true);
    });
    head.append(c);
  }
  head.append(h('span', 'cb-fade'), colsButton(id, cols, ctx, hid.size));
  list.prepend(head);
}
// The columns button (last child of the header row, absolute: no track, a fixed slot) and its popover: one checkbox per column in the current order, applied at once; the essential column is checked and disabled; Reset restores order, widths and hidden columns of the panel. One popover for all panels (a child of body), `cpop` = { id, cols, ctx, btn } of the panel it serves.
const cpop = { el: null, id: null, cols: null, ctx: null, btn: null, sig: '' };
const colsEmpty = (body, c) => !c.cell || ![...body.querySelectorAll(c.cell)].some((e) => e.textContent.trim() || e.children.length);
const colsChanged = (cols, id) => !!(colsTouched(id) || colsSaved(id).length || Object.keys(colsLoad(id)).length);
function colsButton(id, cols, ctx, n) {
  const b = h('button', `cb${n ? ' has' : ''}`, h('i'), Object.assign(h('b', '', n > 9 ? '9+' : String(n)), { hidden: !n }));
  b.type = 'button'; b.dataset.fk = 'cb'; b.title = 'Show or hide columns'; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'cpop'); b.setAttribute('aria-expanded', String(cpop.id === id)); b.setAttribute('aria-label', n ? `Columns, ${n} hidden` : 'Columns');
  b.onclick = () => (cpop.id === id ? cpopClose(false) : cpopOpen(id, cols, ctx, b));
  return b;
}
function cpopOpen(id, cols, ctx, btn) {
  if (cpop.id) cpopClose(false);
  if (!cpop.el) {
    const el = cpop.el = h('div', 'cpop'); el.id = 'cpop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Columns'); el.hidden = true; document.body.append(el);
    el.addEventListener('keydown', (ev) => {
      const fs = [...el.querySelectorAll('input:not(:disabled), .rs')], i = fs.indexOf(document.activeElement);
      if (ev.key === 'Tab' && i >= 0 && (ev.shiftKey ? i === 0 : i === fs.length - 1)) { ev.preventDefault(); cpopClose(true); } // Tab out closes
      else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && fs.length) { ev.preventDefault(); fs[(i + (ev.key === 'ArrowDown' ? 1 : -1) + fs.length) % fs.length].focus(); }
    });
    addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && cpop.id) { ev.stopPropagation(); cpopClose(true); } }, true); // capture phase: the page's own Escape (leave the agent) must not also fire
    addEventListener('pointerdown', (ev) => { if (cpop.id && !el.contains(ev.target) && !cpop.btn?.contains(ev.target)) cpopClose(false); }, true);
    addEventListener('resize', () => { if (cpop.id) cpopPlace(); });
  }
  Object.assign(cpop, { id, cols, ctx, btn, sig: '' }); btn.setAttribute('aria-expanded', 'true');
  cpopFill(); cpop.el.hidden = false; cpopPlace();
  cpop.el.querySelector('input:not(:disabled)')?.focus();
}
function cpopClose(refocus) {
  if (!cpop.id) return;
  const id = cpop.id, btn = document.querySelector(`#panels [data-panel="${CSS.escape(id)}"] .cb`); // the button may have been redrawn since it opened
  cpop.el.hidden = true; cpop.id = null; cpop.btn = null; cpop.sig = ''; btn?.setAttribute('aria-expanded', 'false'); if (refocus) btn?.focus();
}
// After a redraw of the panel: follow the new button, refresh the list; close when the panel has no button any more (folded, narrow, no rows).
function cpopSync(p) {
  const btn = p.el.querySelector('.cb');
  if (!btn || p.el.classList.contains('collapsed')) return cpopClose(false); // a panel that folded itself (an ended pipeline) has no popover either
  cpop.btn = btn; btn.setAttribute('aria-expanded', 'true'); cpopFill(); cpopPlace();
}
function cpopPlace() {
  const r = cpop.btn.getBoundingClientRect(), el = cpop.el, w = el.offsetWidth, hh = el.offsetHeight;
  el.style.left = `${Math.max(4, Math.min(r.right - w, innerWidth - w - 4))}px`;
  el.style.top = `${Math.max(4, r.bottom + 2 + hh > innerHeight - 4 ? r.top - 2 - hh : r.bottom + 2)}px`;
}
// Rebuilds the list only when what it shows changed (a poll redraw of the panel leaves the boxes alone, so a click is never lost), and puts the focus back on the same control.
function cpopFill() {
  const { id, cols, ctx, el } = cpop, hid = colsHidden(cols, id), body = cpop.btn.closest('.pn-body'), focus = el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const spec = colsOrder(cols, colsSaved(id)).map((k) => cols.find((c) => c.key === k)).filter((c) => !c.pin).map((c) => ({ c, on: !hid.has(c.key), hint: c.essential ? 'always' : colsEmpty(body, c) ? 'empty' : '' })), changed = colsChanged(cols, id);
  const sig = JSON.stringify([id, spec.map((r) => [r.c.key, r.on, r.hint]), changed]);
  if (sig === cpop.sig) return;
  cpop.sig = sig;
  const rows = spec.map(({ c, on, hint }) => {
    const box = h('input'); box.type = 'checkbox'; box.checked = on; box.dataset.k = c.key;
    if (c.essential) box.disabled = true;
    box.onchange = () => { // the guard is in code too: an essential column never hides
      const now = colsHidden(cols, id); if (c.essential) return;
      box.checked ? now.delete(c.key) : now.add(c.key); colsHiddenSave(id, now); ctx.rerender();
    };
    return h('label', '', box, h('span', '', c.label), hint && h('span', 'hint', hint));
  });
  const rs = h('button', 'rs', 'Reset columns'); rs.type = 'button'; rs.dataset.k = '@reset'; rs.title = 'Resets order, widths and hidden columns'; rs.setAttribute('aria-disabled', String(!changed));
  rs.onclick = () => { if (rs.getAttribute('aria-disabled') === 'true') return; for (const k of [colsHidKey(id), colsOrderKey(id), colsKey(id)]) try { localStorage.removeItem(k); } catch {} ctx.rerender(); };
  el.replaceChildren(h('h3', '', 'Columns'), ...rows, h('hr'), rs);
  if (focus) (el.querySelector(`[data-k="${CSS.escape(focus)}"]`) ?? rs).focus();
}
function colResize(wrap, body, id, cols) {
  let ord = null; // the order is read from storage once per placement, not per comparison
  const pos = (key) => colsTrackOf(cols, (ord ??= colsShown(cols, id)), key, id), pad = (key) => (pos(key) ? 0 : ROW_PAD); // the track a column is on; the first track holds the row's left padding
  const grid = () => { const l = body.querySelector('.pn-list'), cs = l && getComputedStyle(l), t = cs?.gridTemplateColumns; if (!t || t === 'none') return null; const pl = parseFloat(cs.paddingLeft) + l.clientLeft; return { l, xs: t.split(' ').map(parseFloat), left: l.getBoundingClientRect().left + pl, room: l.clientWidth - pl - parseFloat(cs.paddingRight) }; }; // the resolved tracks, the x they start at, the width they may fill
  const save = (key, w) => { const { [key]: _, ...rest } = colsLoad(id); const all = w === undefined ? rest : { ...rest, [key]: w }; try { Object.keys(all).length ? localStorage.setItem(colsKey(id), JSON.stringify(all)) : localStorage.removeItem(colsKey(id)); } catch {} };
  const hs = cols.map(({ key, v }) => {
    const cr = h('div', 'pn-cr'); let i = 0;
    cr.key = key; cr.dataset.col = key; cr.tabIndex = 0; cr.setAttribute('role', 'separator'); cr.setAttribute('aria-orientation', 'vertical'); cr.setAttribute('aria-label', `Resize column ${key}`);
    cr.place = (g = grid()) => {
      i = pos(key); cr.i = i; const extra = pad(key);
      cr.hidden = !g || i < 0 || g.xs.length <= i; // a hidden column (-1) has no handle
      if (cr.hidden) return;
      cr.setAttribute('aria-valuemin', '0'); cr.setAttribute('aria-valuemax', String(Math.max(Math.floor(g.room - extra), 0))); cr.setAttribute('aria-valuenow', String(Math.max(Math.round(g.xs[i] - extra), 0)));
      const x = g.left + g.xs.slice(0, i + 1).reduce((a, b) => a + b, 0) - wrap.getBoundingClientRect().left;
      const prev = hs.find((c) => c.i === i - 1), stack = prev && !prev.hidden && x - prev.x0 < 1 ? prev.left + 6 : x; // a 0-wide column shares its edge with the previous one
      cr.x0 = x; cr.left = stack; cr.style.left = `${Math.round(stack)}px`;
    };
    // Sets the width and returns the one that fits: a track is capped by the room next to the other columns (the flexible column gives way first), so the stored width is the one on screen.
    const fit = (w) => {
      const extra = pad(key); w = Math.round(Math.max(w, 0)); body.style.setProperty(v, `${w + extra}px`);
      const g = grid(); if (g) w = Math.min(w, Math.max(Math.floor(g.xs[i] - extra), 0));
      body.style.setProperty(v, `${w + extra}px`); placeAll(); return w;
    };
    cr.addEventListener('pointerdown', (ev) => {
      if (ev.button || cr.hidden) return;
      ev.preventDefault(); ord = null; i = pos(key);
      const w0 = Math.max(grid().xs[i] - pad(key), 0), x0 = ev.clientX;
      let w = w0;
      cr.setPointerCapture(ev.pointerId); cr.classList.add('dragging');
      const move = (e) => { w = fit(w0 + e.clientX - x0); };
      cr.addEventListener('pointermove', move);
      const end = () => { cr.removeEventListener('pointermove', move); cr.removeEventListener('pointerup', end); cr.removeEventListener('lostpointercapture', end); cr.classList.remove('dragging'); if (w !== Math.round(w0)) save(key, w); };
      cr.addEventListener('pointerup', end); cr.addEventListener('lostpointercapture', end);
    });
    cr.addEventListener('keydown', (ev) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
      if (!d || cr.hidden) return;
      ev.preventDefault(); ord = null; i = pos(key);
      save(key, fit(grid().xs[i] - pad(key) + d * (ev.shiftKey ? 32 : 8)));
    });
    cr.addEventListener('dblclick', () => { save(key); body.style.removeProperty(v); placeAll(); });
    return cr;
  });
  const placeAll = () => { ord = null; const g = grid(); const labels = [...wrap.querySelectorAll('.chc')]; labels.forEach((c) => { c.tabIndex = c.offsetWidth ? 0 : -1; c.classList.remove('first'); }); labels.find((c) => c.offsetWidth)?.classList.add('first'); if (cpop.btn && wrap.contains(cpop.btn) && !cpop.btn.offsetParent) cpopClose(false); [...hs].sort((a, b) => pos(a.key) - pos(b.key)).forEach((c) => c.place(g)); };
  new ResizeObserver(placeAll).observe(body);
  wrap.place = placeAll;
  return hs;
}
function updateBlock(p, ui) {
  const { panelId, title, data } = p.panel, kind = kindOf(p), status = panelStatus.get(panelId);
  const collapsed = ui.collapsed ?? kind.collapsed?.(data, status) ?? false;
  const sig = JSON.stringify([p.panel, statusSig(status), ui, colsLoad(panelId), colsSaved(panelId), [...colsHidden(COLS[p.panel.kind] ?? [], panelId)], collapsed, replaying, jobSrcList.map((x) => [x.name, x.status])]);
  if (sig === p.sig) return;
  p.sig = sig;
  if (!p.el) {
    p.el = h('section', 'pn'); p.el.dataset.panel = panelId; p.el.dataset.kind = p.panel.kind;
    p.head = h('div', 'pn-h'); p.body = h('div', 'pn-body'); p.body.id = `pnb-${panelId}`;
    p.body.setAttribute('role', 'region');
    p.grip = h('div', 'pn-grip'); p.grip.title = 'Drag to resize · double-click to reset';
    const wrap = h('div', 'pn-wrap', p.body);
    if (COLS[p.panel.kind]) wrap.append(...colResize(wrap, p.body, panelId, COLS[p.panel.kind]));
    p.el.append(p.head, wrap, p.grip);
    gripBody(p);
    p.body.addEventListener('scroll', () => p.body.classList.toggle('scrolled', p.body.scrollTop > 0), { passive: true }); // a soft shadow under the sticky column header
  }
  if (!p.el.classList.contains('dragging') && !p.body.parentElement.querySelector('.pn-cr.dragging')) { // a re-render mid-drag must not overwrite the unsaved size
    p.body.style.height = ui.h ? `${ui.h}px` : '';
    colsApply(p.body, COLS[p.panel.kind] ?? [], colsLoad(panelId), panelId);
  }
  const fk = p.el.contains(document.activeElement) ? document.activeElement.dataset?.fk : null, top = p.body.scrollTop;
  p.el.classList.toggle('collapsed', collapsed);
  p.el.classList.toggle('stale', !!kind.stale?.(data, status));
  p.body.setAttribute('aria-label', title);
  const act = (action, args) => post('/panels/action', { panelId, action, ...args });
  const ctx = { panelId, ui, collapsed, setUi: (patch) => setPanelUi(panelId, patch), rerender: () => { p.sig = ''; renderPanels(); } };
  const sum = kind.summary(data, status), meta = kind.meta?.(data, status), tog = h('button', 'pn-tog', h('i', 'chev'), h('span', 'pn-title', title), sum && h('span', 'pn-sep', '·'), h('span', 'pn-sum', ...sumParts(sum)), !collapsed && meta && h('span', 'pn-meta', meta));
  tog.type = 'button'; tog.dataset.fk = 'tog'; tog.title = sum;
  tog.setAttribute('aria-expanded', String(!collapsed)); tog.setAttribute('aria-controls', p.body.id);
  tog.onclick = () => { setPanelUi(panelId, { collapsed: !collapsed }); ctx.rerender(); };
  p.head.replaceChildren(tog, ...(kind.buttons?.(data, status, act, ctx) ?? []));
  p.body.replaceChildren();
  kind.render(p.body, data, status, act, ctx);
  if (p.panel.kind === 'pipeline') { // a new pipeline view starts with its empty columns unchecked; an explicit choice (even all checked) keeps the saved list
    const cs = COLS.pipeline, def = colsTouched(panelId) ? [] : cs.filter((c) => !c.pin && !c.essential && c.cell && colsEmpty(p.body, c)).map((c) => c.key);
    if (def.join() !== [...(colsDef.get(panelId) ?? [])].join()) { colsDef.set(panelId, new Set(def)); ctx.rerender(); } // shortcut: one redraw; the cells stay in the DOM when hidden, so the second pass finds the same set
  }
  p.body.style.setProperty('--cnt', `${Math.max(0, ...[...p.body.querySelectorAll('.cnt')].map((c) => c.textContent.length))}ch`); // every counter is as wide as the longest one in the panel: the bars end at one x
  p.body.scrollTop = top;
  if (fk) [...p.el.querySelectorAll('[data-fk]')].find((e) => e.dataset.fk === fk)?.focus();
  if (cpop.id === panelId) cpopSync(p);
  p.body.parentNode.place?.();
}
// Shown only with the arbiter selected and at least one panel not hidden by hand.
function renderPanels() {
  const box = $('panels'), all = loadJson(panelUiKey());
  const vis = selected === ARBITER ? [...panelMap.values()].filter((p) => !all[p.panel.panelId]?.hidden) : [];
  vis.sort((a, b) => kindOf(a).rank - kindOf(b).rank || (a.panel.panelId < b.panel.panelId ? -1 : 1));
  box.hidden = !vis.length;
  if (pdrag) return;
  for (const p of vis) updateBlock(p, all[p.panel.panelId] ?? {});
  [...box.children].filter((c) => !vis.some((p) => p.el === c)).forEach((c) => c.remove());
  vis.forEach((p, i) => { if (box.children[i] !== p.el) box.insertBefore(p.el, box.children[i] ?? null); });
}
let panelTimer = 0; // replay delivers many events at once: render after the burst
const schedulePanels = () => { panelTimer ||= setTimeout(() => { panelTimer = 0; renderPanels(); }, 0); };
Object.assign(handlers, {
  panel: (e) => { if (!replaying && (jobRows(e.data).some((r) => r.stale) || jobSrcList.some((p) => p.status === 'changed'))) jobSrcSoon(); const old = panelMap.get(e.panelId); panelMap.set(e.panelId, { panel: { panelId: e.panelId, kind: e.kind, title: e.title, data: e.data, badge: e.badge }, el: old?.el, head: old?.head, body: old?.body, sig: '' }); if (e.kind === 'jobs') for (const q of panelMap.values()) if (q.panel.kind === 'pipeline') q.sig = ''; schedulePanels(); }, // a pipeline's lines show the runs of the jobs panel
  panel_removed: (e) => { if (cpop.id === e.panelId) cpopClose(false); panelMap.get(e.panelId)?.el?.remove(); panelMap.delete(e.panelId); schedulePanels(); },
  panel_status: (e) => { if (!replaying && Array.isArray(e.detail) && e.detail.some((d) => d?.ok === false)) jobSrcSoon(); panelStatus.set(e.panelId, e); schedulePanels(); },
  job_source_proposed: (e) => { showProposal(e); jobSrcSoon(); },
  provider_proposed: (e) => handlers.job_source_proposed(e), // event names of older logs
  provider_decided: (e) => handlers.job_source_decided(e),
  job_source_decided: (e) => { document.querySelector(`[data-job-source="${CSS.escape(e.name)}"]${e.hash ? `[data-hash="${CSS.escape(e.hash)}"]` : ''}`)?.remove(); jobSrcSoon(); },
});
const ready = handlers.ready;
handlers.ready = (e) => { ready(e); schedulePanels(); };

// ---- job sources: approval card, job sources dialog, per-workspace choice ----
const pendingProps = () => [...document.querySelectorAll('#asks [data-job-source]')].map((c) => c.dataset.jobSource);
// Fetch a job source's files into a <pre>; resolves true once shown. Approving stays off until then.
async function loadJobSourceFiles(name, hash, view) {
  try {
    const r = await fetch(`/job-sources/files?name=${encodeURIComponent(name)}&hash=${encodeURIComponent(hash ?? '')}`);
    if (!r.ok) { view.textContent = `files failed: ${(await r.text()) || r.status}`; view.hidden = false; return false; }
    const j = await r.json(), list = Array.isArray(j) ? j : Array.isArray(j.files) ? j.files : Object.entries(j).map(([path, text]) => ({ path, text }));
    view.textContent = list.map((x) => `── ${x.path ?? x.name}${x.truncated ? ' (cut)' : ''}\n${x.binary ? '(binary file, not shown)' : x.text ?? x.content ?? ''}`).join('\n\n');
    view.hidden = false; return list.length > 0;
  } catch { view.textContent = 'files failed'; view.hidden = false; return false; }
}
function showProposal(e) {
  document.querySelector(`[data-job-source="${CSS.escape(e.name)}"]`)?.remove();
  const m = e.manifest ?? {}, poll = m.pollS ?? m.poll_s ?? m.pollSeconds, card = h('div', 'ask job-source');
  card.dataset.jobSource = e.name; card.dataset.hash = e.hash ?? '';
  const files = (Array.isArray(e.files) ? e.files : []).map((f) => (typeof f === 'string' ? { path: f } : f));
  const view = h('pre'); view.textContent = 'Loading files…';
  const reason = Object.assign(document.createElement('input'), { placeholder: 'Reason (optional)' });
  const decide = (ok) => post(ok ? '/job-sources/approve' : '/job-sources/reject', { name: e.name, hash: e.hash, ...(ok ? {} : { reason: reason.value.trim() || undefined }) });
  const approve = h('button', '', 'Approve'), reject = h('button', 'deny', 'Reject');
  const click = async (ok) => { approve.disabled = reject.disabled = true; if (!(await decide(ok))) approve.disabled = reject.disabled = false; }; // one decision per card: a second click would race the first
  approve.onclick = () => click(true); reject.onclick = () => click(false);
  approve.disabled = true; // the files must be on screen before Approve works
  loadJobSourceFiles(e.name, e.hash, view).then((ok) => { approve.disabled = !ok; });
  card.append(...[
    h('div', '', `New job source: ${e.name}`), h('small', '', [m.kind ?? 'jobs', m.description].filter(Boolean).join(' · ')), e.note && h('small', '', e.note),
    ...(e.warnings ?? []).map((w) => h('div', 'warn', String(w))),
    h('div', 'warn', `Runs${poll ? ` every ${poll} s` : ' on a timer'} with your rights, outside any sandbox.`),
    m.cwd && h('div', 'warn', `Runs in ${m.cwd}`),
    m.needs && h('small', '', `Needs: ${[].concat(m.needs).join(', ')}`),
    h('pre', '', JSON.stringify(m, null, 2)),
    e.hash && h('small', 'hash', `Folder hash ${String(e.hash).slice(0, 12)}`),
    h('small', '', files.length ? `Files: ${files.map((f) => f.path ?? f.name).join(', ')}` : 'Files'), view,
    e.report && h('pre', '', typeof e.report === 'string' ? e.report : JSON.stringify(e.report, null, 2)),
    reason, approve, reject].filter(Boolean));
  $('asks').append(card);
  if ($('job-sources').open) renderJobSources();
}
const jobSrcSel = new Map(), jobSrcSeen = new Map(); // unsaved checkbox choices and job source hashes whose files were shown; they survive re-renders
let jobSrcFor = null; // workspace summary while choosing its job sources, else null (manage list)
function renderJobSources() {
  const w = jobSrcFor, list = jobSrcList.filter((p) => p.name);
  $('jobSourceTitle').textContent = w ? `JOB SOURCES FOR ${w.name.toUpperCase()}` : 'JOB SOURCES';
  $('jobSourceSave').hidden = !w;
  const boxes = [], pend = pendingProps().filter((n) => !list.some((p) => p.name === n && p.status === 'approved'));
  $('jobSourceList').replaceChildren(...(pend.length ? [h('p', 'warn', `${pend.length} waiting for approval: ${pend.join(', ')} (see the cards above the chat)`)] : []), ...(list.length ? list.map((p) => {
    const row = h('div'), info = h('span', 'pi', p.name, h('small', '', [p.status, p.description, p.error].filter(Boolean).join(' · ')));
    if (p.screenshot) { const t = h('img', 'pthumb'); t.alt = `${p.name} screenshot`; t.loading = 'lazy'; t.src = `/job-sources/screenshot?name=${encodeURIComponent(p.name)}&v=${p.hash ?? ''}`; t.onerror = () => t.remove(); row.append(t); }
    if (w) {
      const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: jobSrcSel.get(p.name) ?? (!w.jobSources?.length || w.jobSources.includes(p.name)), disabled: p.status !== 'approved' });
      c.dataset.name = p.name; c.onchange = () => jobSrcSel.set(p.name, c.checked); boxes.push(c);
      row.append(h('label', '', c, info));
    } else {
      row.append(info);
      if (p.status === 'not-approved' || p.status === 'changed') {
        const b = h('button', '', p.status === 'changed' ? 'APPROVE AGAIN' : 'APPROVE'); b.type = 'button';
        const view = h('pre'); view.hidden = !jobSrcSeen.has(p.hash);
        const show = h('button', '', 'FILES'); show.type = 'button';
        const load = async () => { const ok = await loadJobSourceFiles(p.name, p.hash, view); b.disabled = !ok; if (ok) jobSrcSeen.set(p.hash, true); };
        show.onclick = load; b.disabled = true; b.title = 'Approve is enabled once the files are shown'; load(); // the files load by themselves: a disabled button with no visible reason looked like a dead click
        b.onclick = async () => { if (await post('/job-sources/approve', { name: p.name, hash: p.hash })) { await loadJobSources(); refreshTabs(); } };
        row.append(show, b, view);
      }
    }
    const det = h('button', 'pdet', 'DETAILS'); det.type = 'button'; det.title = 'Show the manifest and approval state (read-only)'; det.dataset.name = p.name; det.onclick = () => showJobSourceDetails(p.name);
    row.append(det);
    return row;
  }) : [h('p', '', 'No job sources yet.')]));
  $('jobSourceSave').onclick = async (ev) => {
    ev.preventDefault();
    const on = boxes.filter((c) => c.checked && !c.disabled).map((c) => c.dataset.name);
    if (!on.length) return toast('Pick at least one job source');
    if (await post('/workspaces/job-sources', { ws: w.id, jobSources: on.length === boxes.filter((c) => !c.disabled).length ? [] : on })) { $('job-sources').close(); refreshTabs(); }
  };
}
// ---- connections: how agents reach an LLM (gateway or Anthropic login) ----
const connLabel = (id) => (connList.connections.find((c) => c.id === id) ?? connList.connections.find((c) => c.id === connList.default))?.name ?? 'Anthropic login';
function renderVia() {
  $('via').hidden = !WS;
  $('via').textContent = WS ? `via ${connLabel(wsConn.get(WS))}` : '';
}
$('via').onclick = () => WS && connectionWs(WS);
$('via').onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); $('via').click(); } };
async function loadConnections() {
  try { connList = await (await fetch('/connections', { cache: 'no-store' })).json(); } catch {}
  const sel = $('wsConn'), d = connList.connections.find((c) => c.id === connList.default), keep = sel.value;
  sel.replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: d ? `Default: ${d.name}` : 'Anthropic login (default)' }), ...connList.connections.map((c) => Object.assign(document.createElement('option'), { value: c.id, textContent: c.name })));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep; // a rebuild must not reset the user's pick
  $('wsConnBtn').textContent = sel.selectedOptions[0].textContent;
  if (cfEditing) $('cfDefault').disabled = !!connList.connections.find((c) => c.id === cfEditing)?.isDefault;
  renderVia();
  if ($('connections').open) renderConnections();
}
let cfEditing = null; // connection id being edited, '' = a new one, null = form closed
const cfResult = (text, cls = '') => { $('connResult').textContent = text; $('connResult').className = cls; };
// An error shows in the form; when the form is hidden (the Anthropic login row) nobody sees it there, so it is a toast.
const cfFail = (text) => { cfResult(text, 'bad'); if ($('connForm').hidden) toast(text); };
function renderConnections() {
  const btn = (label, onclick) => Object.assign(h('button', '', label), { type: 'button', onclick });
  const tag = () => h('span', 'pbadge active', 'DEFAULT'); // one right-aligned group per row: the tag or SET AS DEFAULT, then EDIT
  const rows = [h('div', '', h('span', 'cn', 'Anthropic login', h('small', '', 'built-in: the Claude login of this computer')), h('span', 'ract', connList.default === null ? tag() : btn('SET AS DEFAULT', () => setDefault(''))))];
  for (const c of connList.connections) {
    rows.push(h('div', '', h('span', 'cn', c.name, h('small', '', c.baseUrl)), h('span', 'ract', c.isDefault ? tag() : btn('SET AS DEFAULT', () => setDefault(c.id)), btn('EDIT', () => editConnection(c)))));
  }
  $('connList').replaceChildren(...rows);
}
function editConnection(c, focus = true) {
  cfEditing = c ? c.id : '';
  $('connForm').hidden = false;
  $('cfName').value = c?.name ?? ''; $('cfUrl').value = c?.baseUrl ?? ''; $('cfKey').value = '';
  $('cfKey').placeholder = c?.hasKey ? 'stored, leave empty to keep' : '';
  $('cfKey').required = !c?.hasKey;
  // a NEW connection starts with the suggested ids as real values (selected on focus); an edit shows exactly what is stored
  for (const [id, k] of [['cfHaiku', 'modelHaiku'], ['cfSonnet', 'modelSonnet'], ['cfOpus', 'modelOpus']]) $(id).value = c ? c[k] ?? '' : $(id).placeholder;
  $('cfDefault').hidden = $('cfDelete').hidden = !c; $('cfDefault').disabled = !!c?.isDefault;
  cfResult('');
  if (focus) $('cfName').focus();
}
document.querySelectorAll('#connForm .models input').forEach((i) => i.addEventListener('focus', () => i.select()));
function closeConnForm() { cfEditing = null; $('connForm').hidden = true; $('cfKey').value = ''; cfResult(''); }
async function connCall(path, data, reload = true) {
  const r = await postJson(path, data).catch((e) => e);
  if (r instanceof Error) { cfFail(`${path.slice(1)} failed: ${r.message}`); return null; }
  const text = await r.text();
  if (!r.ok) { cfFail(text || `failed (${r.status})`); return null; }
  if (reload) { await loadConnections(); refreshTabs(); }
  return text ? JSON.parse(text) : {};
}
const cfBody = () => ({ name: $('cfName').value, baseUrl: $('cfUrl').value, apiKey: $('cfKey').value, modelHaiku: $('cfHaiku').value, modelSonnet: $('cfSonnet').value, modelOpus: $('cfOpus').value });
// Create or update from the form; the key field is cleared as soon as it is sent, so no secret stays in the page.
async function saveConnection() {
  const body = cfBody();
  const was = cfEditing && connList.connections.find((x) => x.id === cfEditing), n = was && was.baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '') !== body.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/i, '') ? connUsers(was.id).length : 0;
  if (n && await choose('CHANGE THE ADDRESS?', '', `${n} workspace${n > 1 ? 's use' : ' uses'} "${was.name}". A new base URL is another endpoint: ${sessionsNote(n)} Files and worktrees stay.`, [{ value: 'ok', label: 'SAVE AND RESTART', danger: true }]) !== 'ok') return null;
  const c = await connCall(cfEditing ? '/connections/update' : '/connections/create', cfEditing ? { id: cfEditing, ...body } : body);
  if (!c) return null;
  if (n) toast(`Sessions of ${n} workspace${n > 1 ? 's' : ''} restarted`);
  $('cfKey').value = ''; cfEditing = c.id; editConnection(connList.connections.find((x) => x.id === c.id), false);
  return c;
}
$('connForm').onsubmit = async (ev) => { ev.preventDefault(); if (await saveConnection()) cfResult('Saved', 'good'); };
$('cfTest').onclick = async () => {
  if (!$('connForm').reportValidity()) return;
  cfResult('Testing…');
  const t = await connCall('/connections/test', { ...(cfEditing ? { id: cfEditing } : {}), ...cfBody() }, false);
  if (!t) return;
  $('connResult').className = t.ok ? 'good' : 'bad';
  $('connResult').replaceChildren(h('div', '', t.ok ? 'All models work' : 'Some models failed'), ...t.results.map((r) => h('div', r.ok ? 'good' : 'bad', `${r.ok ? 'OK' : 'FAIL'} ${r.alias} → ${r.model}${r.ok ? (r.answered && r.answered !== r.model ? ` (answered ${r.answered})` : '') : `: ${r.status ? `HTTP ${r.status} ` : ''}${r.error || 'no answer'}`}`)));
};
// Workspaces whose agents use this connection now: their own pick, or no valid pick and this one is the default ('' = Anthropic login).
const connUsers = (id) => [...wsNames.keys()].filter((w) => { const own = wsConn.get(w); return (own && connList.connections.some((c) => c.id === own) ? own : connList.default ?? '') === id; });
const sessionsNote = (n) => `Agents of ${n} workspace${n > 1 ? 's' : ''} stop and start new sessions without their earlier conversation.`;
async function setDefault(id) {
  const now = connList.default ?? '', n = connUsers(now).filter((w) => !(wsConn.get(w) && connList.connections.some((c) => c.id === wsConn.get(w)))).length;
  if (id === now) return;
  if (n && await choose('CHANGE THE DEFAULT?', '', `${n} workspace${n > 1 ? 's use' : ' uses'} the default connection. ${sessionsNote(n)} Files and worktrees stay.`, [{ value: 'ok', label: 'CHANGE AND RESTART', danger: true }]) !== 'ok') return;
  if (!await connCall('/connections/default', { id })) return;
  const msg = `Default connection: ${connLabel(id || undefined)}${n ? `. Sessions of ${n} workspace${n > 1 ? 's' : ''} restarted` : ''}`;
  cfResult(msg, 'good'); toast(msg);
}
$('cfDefault').onclick = () => setDefault(cfEditing);
$('cfDelete').onclick = async () => {
  const c = connList.connections.find((x) => x.id === cfEditing); if (!c) return;
  if (await choose('DELETE CONNECTION', '', `Delete "${c.name}"? Its key is removed from this computer.`, [{ value: 'ok', label: 'DELETE', danger: true }]) !== 'ok') return;
  if (await connCall('/connections/delete', { id: c.id })) closeConnForm();
};
$('cfCancel').onclick = closeConnForm;
$('connAdd').onclick = () => editConnection(null);
$('connections').addEventListener('close', closeConnForm);
async function openConnections() { await loadConnections(); renderConnections(); closeConnForm(); $('connections').showModal(); }
// Changing it ends every session of the workspace: a transcript must not continue under another provider.
async function connectionWs(id) {
  await loadConnections();
  const cur = wsConn.get(id) ?? '', d = connList.connections.find((c) => c.id === connList.default);
  const pick = await choose('CONNECTION', `Workspace ${wsNames.get(id) ?? id}. Now: ${connLabel(cur || undefined)}.`, 'How should its agents reach an LLM?', [
    { value: '__default', label: d ? `DEFAULT (${d.name})` : 'ANTHROPIC LOGIN (DEFAULT)' }, ...connList.connections.map((c) => ({ value: c.id, label: c.name }))]);
  if (!pick || (pick === '__default' ? '' : pick) === cur) return;
  if (await choose('RESTART SESSIONS?', '', 'All agents of this workspace stop and start new sessions without their earlier conversation. Files and worktrees stay.', [{ value: 'ok', label: 'CHANGE AND RESTART', danger: true }]) !== 'ok') return;
  const r = await wsPost('/workspaces/connection', { ws: id, connectionId: pick === '__default' ? '' : pick });
  if (!r.ok) toast(`connection failed: ${r.text}`);
  refreshTabs();
}
loadConnections();

function shotLink(name, v) {
  const a = h('a'), img = h('img'); a.href = `/job-sources/screenshot?name=${encodeURIComponent(name)}&v=${v ?? ''}`; a.target = '_blank'; a.rel = 'noopener';
  img.alt = `${name} screenshot`; img.src = a.href; a.append(img); return a;
}
// Read-only details of one source: manifest (env values masked by the server), files, approval state and hashes.
async function showJobSourceDetails(name) {
  $('pdTitle').textContent = `JOB SOURCE ${name}`; $('pdBody').replaceChildren(h('p', '', 'Loading…'));
  if (!$('jobSourceDetails').open) $('jobSourceDetails').showModal();
  try {
    const r = await fetch(`/job-sources/details?name=${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error(await r.text() || r.statusText);
    const d = await r.json(), ST = { approved: ['Approved', 'good'], 'not-approved': ['Not approved', 'bad'], changed: ['Changed since approval, needs re-approval', 'bad'], invalid: ['Invalid', 'bad'] }[d.status] ?? [d.status, ''];
    // replaceChildren renders undefined/null/0 as text, so drop the empty slots (h() does this for its own children only)
    $('pdBody').replaceChildren(...[
      h('div', 'pd-state ' + ST[1], d.status === 'approved' && d.approvedAt ? `${ST[0]} · ${new Date(d.approvedAt).toLocaleString()}` : ST[0]), d.error && h('div', 'bad', d.error),
      ...(d.warnings ?? []).map((x) => h('div', 'pd-warn', `Warning: ${x}`)),
      d.screenshot ? h('div', 'pd-shot', h('small', '', 'Screenshot (click for full size)'), shotLink(name, d.currentHash)) : null,
      h('small', '', 'Folder'), h('div', 'pd-folder', d.folder),
      h('small', '', 'Manifest (env values are masked; args are shown as written)'), h('pre', 'pd-manifest', d.manifestText ?? d.manifestError ?? ''),
      h('small', '', 'Files'), h('div', 'pd-files', (d.files ?? []).length ? d.files.join(', ') : 'none'),
      d.docs.length && h('small', '', `Docs: ${d.docs.join(', ')}`)].filter(Boolean));
  } catch (e) { $('pdBody').replaceChildren(h('p', 'bad', `Cannot load: ${e.message}`)); }
}
function openJobSources(w = null) { if (!$('job-sources').open) jobSrcSel.clear(); jobSrcFor = w; renderJobSources(); if (!$('job-sources').open) $('job-sources').showModal(); loadJobSources(); }

// Vertical wheel scrolls the tab strip sideways.
$('tabs').addEventListener('wheel', (ev) => { if (!ev.deltaY) return; ev.preventDefault(); $('tabs').scrollLeft += ev.deltaY; }, { passive: false });
addEventListener('pagehide', () => setDraft());
refreshTabs();
setInterval(refreshTabs, 2000);
