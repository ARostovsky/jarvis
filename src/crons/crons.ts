// The built-in cron: per-workspace scheduled timers that live in the server, so they survive agent
// stops, arbiter resets and server restarts (the SDK's session-only crons die with the CLI process;
// they are disabled in the session env, see agents.ts). The store is one JSON file per workspace,
// written temp-plus-rename like pins.ts and validated against crons.schema.json; the scheduler is
// the runners arm/tick pattern (unref'd timer, injectable clock, a tick that can be called by
// tests). No LLM, no SDK, no import of agents.ts: the delivery is the injected onFire.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type CronExpr, nextMatch, parseCronExpr } from './cron-expr.ts';
import { validateAgainst } from '../runners/runner-schema.ts';
import type { PanelsApi } from '../runners/runners.ts';

export const MAX_CRONS = 12; // per workspace, the same bound as the pins lists
export const MAX_PROMPT = 4000;
export const MAX_DESC = 200; // the optional user-facing note; absent on every cron stored before it
const STAGGER_MS = 2000; // boot catch-up: this many ms between two past-due fires
const ARM_CAP_MS = 30_000; // the timer never sleeps longer than this, so clock steps cannot strand a due cron

export type Cron = {
  id: string; // cron-<8 hex>, stable across restarts
  cron: string; // the expression as given, 5 fields
  prompt: string; // the message delivered at each fire
  description?: string; // the user-facing note the panel shows beside the prompt and the setup list in the prompt's place
  agent: string; // the agent id that receives the fire (the arbiter when created without one)
  recurring: boolean; // false: fire once at the next match, then the entry is removed
  createdAt: number;
  lastFired?: number;
  nextDue: number; // ms since the epoch; persisted, so downtime is detectable at boot
};

export type CronInput = { cron: unknown; prompt: unknown; description?: unknown; recurring?: unknown; agent?: unknown };

export type CronsOpts = {
  file: string; // <data>/workspaces/<id>/crons.json
  panels: PanelsApi;
  defaultAgent: string; // the target when a cron names none (the workspace's arbiter)
  knows: (id: string) => boolean; // whether an agent id exists in this workspace (tool input check)
  onFire: (c: Cron) => void; // the delivery attempt; must not throw
  now?: () => number; // injectable clock, tests drive tick() with it
  timers?: boolean; // false: never arm a timer (tests call tick() by hand)
};

// One plain reason per invalid part, for the arbiter to read; undefined when the input is good.
// `now` is the moment the never-fires check searches from.
export function cronProblem(i: CronInput, o: Pick<CronsOpts, 'knows' | 'defaultAgent'>, now: number): string | undefined {
  if (typeof i.cron !== 'string' || !i.cron.trim()) return 'cron: give a 5-field cron expression, e.g. "*/29 * * * *" or "0 9 * * 1-5"';
  const e = parseCronExpr(i.cron);
  if (typeof e === 'string') return `cron: ${e}`;
  if (nextMatch(e, now) === undefined) return `cron: "${i.cron.trim().slice(0, 40)}" fires on no day within a year`;
  if (typeof i.prompt !== 'string' || !i.prompt.trim()) return 'prompt: give the message each fire delivers';
  if (i.prompt.length > MAX_PROMPT) return `prompt: over ${MAX_PROMPT} characters`;
  if (i.description !== undefined && (typeof i.description !== 'string' || i.description.trim().length > MAX_DESC)) return `description: a note of at most ${MAX_DESC} characters, or leave it out`; // empty means absent
  if (i.recurring !== undefined && typeof i.recurring !== 'boolean') return 'recurring: true or false';
  if (i.agent !== undefined) {
    const id = typeof i.agent === 'string' ? i.agent.trim() : '';
    if (!id) return 'agent: an agent id of this workspace, or leave it out for the arbiter';
    if (!o.knows(id)) return `agent: no agent "${id.slice(0, 40)}" in this workspace`;
  }
  return undefined;
}

// The panel payload entry: everything the read-only list shows, nextRun the server itself computed.
export const cronView = (c: Cron) => ({ id: c.id, cron: c.cron, prompt: c.prompt, ...(c.description !== undefined && { description: c.description }), agent: c.agent, recurring: c.recurring, createdAt: c.createdAt, ...(c.lastFired !== undefined && { lastFired: c.lastFired }), nextRun: c.nextDue });

export function createCrons(o: CronsOpts) {
  const now = o.now ?? Date.now;
  const crons = new Map<string, Cron>();
  const exprs = new Map<string, CronExpr>();
  const queued = new Map<string, { agent: string; text: string }>(); // cron id -> the latest undelivered tick of that cron
  let timer: ReturnType<typeof setTimeout> | undefined, started = false, readonlyFile = false;
  const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };
  const exprOf = (c: Cron): CronExpr | undefined => {
    let e = exprs.get(c.id);
    if (!e) { const p = parseCronExpr(c.cron); if (typeof p === 'string') return undefined; exprs.set(c.id, e = p); }
    return e;
  };

  // ---- the file ----
  // A corrupt file is renamed crons.json.bad-<time> and starts empty (the pins pattern: keep what the
  // user had); an entry that fails the schema or does not parse is dropped with a warning, the rest run.
  // A version above 1 is never rewritten: every mutation is refused until this Jarvis is updated.
  function load() {
    if (!existsSync(o.file)) return;
    let j: any;
    try { j = JSON.parse(readFileSync(o.file, 'utf8')); } catch { j = null; }
    if (j === null || typeof j !== 'object') { badFile(); return; }
    if (typeof j.version === 'number' && j.version > 1) { readonlyFile = true; console.warn(`crons ${o.file}: version ${j.version}, this Jarvis writes version 1; the file is left alone`); return; }
    const problems = validateAgainst('crons', j, o.file);
    if (problems.some((p) => p.path.length < 2)) { badFile(); return; } // the shell itself: not a crons file
    const bad = new Set<number>();
    for (const p of problems) if (p.path.length >= 2 && p.path[0] === 'crons' && typeof p.path[1] === 'number') bad.add(p.path[1]);
    const seen = new Set<string>();
    const list: any[] = Array.isArray(j.crons) ? j.crons : [];
    if (list.length > MAX_CRONS) console.warn(`crons ${o.file}: ${list.length} entries, at most ${MAX_CRONS} run; the newest beyond the cap are dropped`);
    for (const [n, raw] of list.slice(0, MAX_CRONS).entries()) {
      if (bad.has(n)) { console.warn(`crons ${o.file}: entry ${n + 1} dropped, ${problems.find((p) => p.path[1] === n)?.message ?? 'invalid'}`); continue; }
      const c: Cron = { id: raw.id, cron: raw.cron, prompt: raw.prompt, ...(raw.description !== undefined && { description: raw.description }), agent: raw.agent, recurring: raw.recurring, createdAt: raw.createdAt, ...(raw.lastFired !== undefined && { lastFired: raw.lastFired }), nextDue: raw.nextDue };
      const e = parseCronExpr(c.cron);
      if (typeof e === 'string') { console.warn(`crons ${o.file}: entry ${n + 1} (${c.id}) dropped, its expression does not parse: ${e}`); continue; }
      if (seen.has(c.id)) { console.warn(`crons ${o.file}: entry ${n + 1} dropped, a cron ${c.id} is already loaded`); continue; }
      seen.add(c.id);
      exprs.set(c.id, e);
      crons.set(c.id, c);
    }
  }
  function badFile() {
    console.warn(`crons ${o.file}: not a readable crons file, moved to crons.json.bad-<time> and started empty`);
    try { renameSync(o.file, `${o.file}.bad-${Date.now()}`); } catch { /* nothing to keep */ }
  }
  function save() {
    if (readonlyFile) fail(`crons file is a newer version, this Jarvis cannot write it; update Jarvis`, 409);
    mkdirSync(dirname(o.file), { recursive: true });
    const tmp = `${o.file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, crons: [...crons.values()] }, null, 2)}\n`);
    renameSync(tmp, o.file);
  }

  // ---- the panel ----
  const byDue = (a: Cron, b: Cron) => (a.nextDue - b.nextDue) || (a.id < b.id ? -1 : 1);
  function publish() {
    const list = [...crons.values()].sort(byDue);
    if (!list.length) return void o.panels.removePanel('crons');
    // Never logged: the file is the store, the panel is rebuilt from it at each start.
    o.panels.setPanel({ panelId: 'crons', kind: 'crons', title: 'Crons', data: { crons: list.map(cronView) } }, null);
  }

  // ---- the scheduler ----
  function arm() {
    if (!started || o.timers === false || timer || !crons.size) return;
    const next = Math.min(...[...crons.values()].map((c) => c.nextDue));
    timer = setTimeout(() => { timer = undefined; try { tick(); } catch (e) { console.warn(`crons ${o.file}: tick: ${String(e)}`); } finally { arm(); } }, Math.max(50, Math.min(next - now(), ARM_CAP_MS)));
    timer.unref();
  }
  // Fires every cron due at `t`. A missed occurrence is not replayed: the cron fires once now and its
  // schedule resumes from the fire. A recurring cron whose expression can fire on no day within a
  // year after this fire (a pinned date that passed) is removed at that fire.
  function tick(t = now()) {
    const due = [...crons.values()].filter((c) => c.nextDue <= t).sort(byDue);
    let changed = false;
    for (const c of due) {
      try { o.onFire(c); } catch (e) { console.warn(`crons ${o.file}: fire of ${c.id}: ${String(e)}`); }
      changed = true;
      // A spent one-shot leaves the store with no other trace, so the removal says itself in server.log.
      if (!c.recurring) { console.warn(`crons ${o.file}: ${c.id} removed, the one-shot fired its only match`); crons.delete(c.id); exprs.delete(c.id); continue; } // a one-shot is spent; its queued tick, if any, still delivers
      c.lastFired = t;
      const e = exprOf(c); // always good: load and create validated it
      const next = e ? nextMatch(e, t) : undefined;
      if (next === undefined) {
        console.warn(`crons ${o.file}: ${c.id} removed, its schedule fires on no day within a year after this fire`);
        crons.delete(c.id); exprs.delete(c.id); queued.delete(c.id);
      } else c.nextDue = next;
    }
    if (changed) { save(); publish(); }
  }

  // ---- the API ----
  function checkNew(i: CronInput) {
    const p = cronProblem(i, o, now());
    if (p) fail(p);
  }
  // After checkNew the expression is known good; this only types it.
  const parsed = (cron: string): CronExpr => parseCronExpr(cron) as CronExpr;
  function create(i: CronInput): Cron {
    if (readonlyFile) fail(`crons file is a newer version, this Jarvis cannot write it; update Jarvis`, 409);
    checkNew(i);
    if (crons.size >= MAX_CRONS) fail(`this workspace holds at most ${MAX_CRONS} crons: delete one first`);
    const id = `cron-${randomBytes(4).toString('hex')}`;
    const cron = (i.cron as string).trim();
    const c: Cron = { id, cron, prompt: (i.prompt as string).trim(), ...(typeof i.description === 'string' && i.description.trim() && { description: i.description.trim() }), agent: typeof i.agent === 'string' && i.agent.trim() ? i.agent.trim() : o.defaultAgent, recurring: i.recurring === false ? false : true, createdAt: now(), nextDue: nextMatch(parsed(cron), now())! };
    crons.set(id, c);
    exprs.set(id, parsed(cron));
    save(); publish(); arm();
    return c;
  }
  function update(id: string, i: Partial<CronInput>): Cron {
    if (readonlyFile) fail(`crons file is a newer version, this Jarvis cannot write it; update Jarvis`, 409);
    const c = crons.get(id);
    if (!c) return fail(`no cron ${id}`, 404);
    const next: Cron = { ...c };
    if (i.cron !== undefined) next.cron = String(i.cron);
    if (i.prompt !== undefined) next.prompt = String(i.prompt);
    if (i.description !== undefined) { const d = String(i.description).trim(); if (d) next.description = d; else delete next.description; } // an emptied note clears it
    if (i.agent !== undefined) next.agent = String(i.agent);
    if (i.recurring !== undefined) next.recurring = i.recurring === true;
    // The merged entry must be valid as a whole; the agent is re-checked only when it changed, so a
    // cron whose target died since (the file may hold those) can still be fixed or reprompted.
    checkNew({ ...next, agent: i.agent === undefined ? undefined : next.agent });
    next.cron = next.cron.trim(); next.prompt = next.prompt.trim();
    if (i.cron !== undefined) { next.nextDue = nextMatch(parsed(next.cron), now())!; exprs.set(id, parsed(next.cron)); } // a new schedule starts from now
    crons.set(id, next);
    save(); publish(); arm();
    return next;
  }
  function remove(id: string) {
    if (readonlyFile) fail(`crons file is a newer version, this Jarvis cannot write it; update Jarvis`, 409);
    if (!crons.delete(id)) fail(`no cron ${id}`, 404);
    exprs.delete(id);
    queued.delete(id); // an explicit delete also cancels the tick a stopped agent has not seen yet
    save(); publish(); arm();
    return { removed: id };
  }
  const list = () => readonlyFile
    ? fail(`crons file is a newer version, this Jarvis cannot read it; update Jarvis`, 409)
    : [...crons.values()].sort(byDue).map((c) => ({ ...c }));

  load();

  return {
    create, update, remove, list, tick, publish,
    // The latest undelivered tick of a cron, for an agent that could not take it when it fired (stopped,
    // error, gone): delivered in front of that agent's next message, like a queued board note.
    queue: (c: Cron, text: string) => { queued.set(c.id, { agent: c.agent, text }); },
    // Every queued tick aimed at `agent`, oldest cron first, and forgets them; take it in deliver().
    takeQueued: (agent: string): string | undefined => {
      const mine = [...queued.entries()].filter(([, q]) => q.agent === agent);
      if (!mine.length) return undefined;
      for (const [k] of mine) queued.delete(k);
      return mine.map(([, q]) => q.text).join('\n\n');
    },
    // Boot: the store is fresh from the file, a past-due cron means downtime, so it fires once now
    // (coalesced, the missed occurrences skipped), staggered so a restart with many due crons does not
    // wake everything in the same second. The staggered times live in memory only: the file keeps the
    // stale due time, so a crash before the fire re-coalesces at the next boot.
    start() {
      started = true;
      if (readonlyFile) return;
      const t = now();
      [...crons.values()].filter((c) => c.nextDue <= t).sort(byDue).forEach((c, i) => { c.nextDue = t + i * STAGGER_MS; });
      publish();
      arm();
    },
    // The workspace is archived: no more fires. The file stays as it is, a restore re-arms from it.
    stop() { started = false; if (timer) clearTimeout(timer); timer = undefined; },
  };
}
export type Crons = ReturnType<typeof createCrons>;
