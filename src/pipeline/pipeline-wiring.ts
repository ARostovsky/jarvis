// Pipeline wiring: the per-workspace controller that persists pipeline events, spawns step agents from the spec and routes the arbiter's moves through the pure core (src/pipeline/pipeline.ts). No SDK: agents and the event log are injected, so a test needs no server.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { REPO_ROOT } from '../runners/runners-wiring.ts';
import { reportLines } from '../agents/verdict.ts';
import { formats } from '../formats.ts';
import { type ScriptHandle, type ScriptRun } from './pipeline-script.ts';
import { hashOf, versionWarn, listSpecs, MAX_SPEC_BYTES, readPlain, resolveSpec, type SpecInfo } from './pipeline-catalog.ts';
import { integrationBranch, type Collected } from './pipeline-git.ts';
import { addItem, advance, arbiterOf, unqueue, queueRerun, slotFree, poolRoom, sigOf, allowedMoves, checkId, everyS, capHit, apply, autoscaleStep, dispatchPlan, externalVerdict, intake, isSerial, itemKey, itemOf, itemSchema, itemSlug, maxPool, metricEntryName, queued, queueItem, queueOf, panelViews, parkLimit, pick, refClash, refill, renderStatus, reuseOf, seedLine, servedBy, stalled, unbooked, VERDICTS, maxItems, type Item, type ItemState, type MetricVerdict, type PanelRow, type PipelineEvent, type PipelineState, type Spec, type Verdict } from './pipeline.ts';
import { getPipelinesConfig } from './pipelines-config.ts';
import { logLine } from '../server/perf.ts';
import { globalEnabledOf } from './pipeline-settings.ts';
import { effectiveAutoscale, overridesFile, parseOverridePatch, readOverrides, revertOverride, writeOverride, type EffectiveAutoscale, type PipelineOverride } from './pipeline-overrides.ts';

export const pipelinesOn = () => getPipelinesConfig().enabled;
// Only the arbiter ever gets these: they are in no tool list of agents or sub-agents.
export const PIPELINE_TOOLS = ['pipeline_start', 'pipeline_advance', 'pipeline_status', 'pipeline_stop', 'pipeline_list', 'pipeline_pool'].map((t) => `mcp__jarvis__${t}`);
export const pipelineToolNames = () => (pipelinesOn() ? PIPELINE_TOOLS : []);

// Last line of a plain pipeline_advance result: the result must not invite a chat reply.
export const QUIET = 'No reply to the user: end your turn now.';
export const PIPELINE_RULES = `A "[pipeline <id>]" line in an agent report is work, not news: make the pipeline_advance call it names in the same turn, and never ask or wait for the user (a step marked arbiter: false moves its item on a clean verified report by itself, and that report never arrives, so do not wait for it). Choose the verdict from the report, and copy the ITEM, REF, REPORT and SIGNATURE values the agent wrote into the call; an item at a watch step has no agent, so a line about the external status of its ref suggests the verdict, and you confirm or change it with the call it names. After a pipeline_advance call write NO text to the user (no "advanced X to step Y", no verdict, no step or item recap, no waiting message), because the user reads the pipeline panel; write to the user only for an ESCALATE line and for the final summary when the pipeline ends; any other turn ends silently after the tool call. Escalations the spec routes to the user (escalate.to user or both, or a matching escalate.rules entry with such a to) are answered by the user in the panel, so tell the user once and resolve nothing yourself, and a matching rule with a step target (step:<name>) reruns the failed item itself (the result line says auto-healed), so no ESCALATE line comes for it and you write nothing. Never use git merge, create a merge commit, push or delete a pipeline branch, and never send_to_agent to an agent that waits in a pipeline pool between items: the server owns it. To start, stop, resume or answer an escalation of a pipeline, invoke the skill "jarvis-skills:pipeline" and follow it.`;
// The path of the instructions for the agent that writes a spec; only with a notes folder, like the runner-source offer text.
export const writeRules = (root = REPO_ROOT) => `To suggest or write a pipeline, invoke the same skill and tell the agent that writes a spec "Read and follow ${join(root, 'templates', 'pipelines', 'SKILL.md')}."`;
// The arbiter's pipeline paragraph, or '' when the pipelines config has enabled: false. The spec-writing instructions need a notes folder.
export const pipelinePrompt = (notes?: string, root = REPO_ROOT) => (pipelinesOn() ? `\n${PIPELINE_RULES} ${notes ? writeRules(root) : ''}` : '');

// The verdict of a finished script command. A timeout fails with the signature script-timeout; a spawn failure or a killed child (no exit code) fails with script-error; both carry no exit. Otherwise the last valid VERDICT line of stdout classifies the move and the exit code settles the rest: 0 is verified, anything else failed. A SIGNATURE line passes on (no automatic exit-code signatures: apply() counts signatures on every move, an invented one would trip the same-failure rule on plain routing).
export function classifyScript(r: ScriptRun): { verdict: Verdict; signature?: string } {
  if (r.timedOut) return { verdict: 'failed', signature: 'script-timeout' };
  if (r.error || r.code === null) return { verdict: 'failed', signature: 'script-error' };
  const lines = (k: string) => reportLines(r.stdout, k);
  const said = lines('VERDICT').map((v) => v.trim().toLowerCase()).filter((v) => (VERDICTS as readonly string[]).includes(v)).at(-1) as Verdict | undefined;
  const signature = sigOf(lines('SIGNATURE').at(-1));
  return { verdict: said ?? (r.code === 0 ? 'verified' : 'failed'), ...(signature && { signature }) };
}

export type StepSpawn = { name: string; task: string; stepPrompt?: string /* the step's system_prompt as written */; role?: string /* the squad role the step names; the spawn closure resolves it into connection, model and effort */; effort?: string; workdir: 'item' | 'none'; pid: string; branch: string }; // pid and branch: where a workdir item step works
export type PipelineDeps = {
  emit(type: string, data: object): void; // persists one event
  changed?(): void; // the state changed: the pipeline panels show it
  spawn(s: StepSpawn): Promise<string>; // starts a step agent owned by the arbiter, returns its id. Async: the worktree add of a workdir step checks out a big repo, off the event loop
  stop(agentId: string): Promise<void>;
  // Agent reuse, both optional (without them a step agent is always new): the state of a step agent, and a message to an idle one.
  agentInfo?(agentId: string): { idle: boolean; tokens: number; costUsd: number; model?: string; effort?: string; stepPrompt?: string; cwd: string } | undefined; // undefined: the agent is gone or stopped
  send?(agentId: string, text: string): Promise<void>;
  // Git on the project repo, all optional (a workspace without a git project has none; steps then run as before).
  prepare?(pid: string, base: string): string | void; // before a start: creates hatari/<pid>-fixes from base, throws when base is no branch; returns a warning when the branch already had commits of its own
  branchTaken?(branch: string): boolean; // a branch of this name exists in git
  collect?(pid: string, branch: string, base: string): Promise<Collected>; // an item reached done: its commits go onto hatari/<pid>-fixes
  finish?(pid: string, branch: string): Promise<string | undefined>; // an item ended: its worktree goes when clean, the branch stays; returns why the worktree stayed
  // Watch steps, all optional (a workspace without status sources has none: such a pipeline cannot start).
  checkSource?(source: string): void; // throws a one-line reason when the status source cannot be used here (not approved, not enabled, changed, off)
  canCancel?(source: string): boolean; // the status source has a cancel command (cancel_runner works with it)
  watching?(source: string, ref: string): boolean; // a row for the external id exists (a restart or the row cap can lose it)
  watch?(source: string, ref: string, label: string, parent: string): void; // starts watching an external id, without waiting for a poll, as a row under `parent` (the key of its item row) in the pipeline's own poller, never the jobs panel; throws when the status source or the id is refused
  // Checks (the spec's `checks`), optional like the watch deps: without them a spec with checks cannot start.
  checks?: {
    check(source: string, o: { id?: string; everyS?: number; ids: number }): void; // throws a one-line reason: the status source cannot be used here, the id or interval is refused, or `ids` ids at once exceed its maxIds
    enlist(source: string, id: string, parent: string, check: string, everyS?: number): void; // adds the check row of an item (polled at most every `everyS` seconds), polls nothing; throws when refused
    drop(parent: string, check?: string): void; // removes the check rows of an item
    poll(source: string): void; // polls the source now (fire and forget)
  };
  // The live rows of the pipeline's own polls (watch refs and check ids), read-only: the pipeline panel payload joins them in (they are in no jobs payload). Optional: without it the panel shows no run or check values (a test wiring).
  runRow?(source: string, id: string): PanelRow | undefined; // the watched run of an item at a watch step
  checkRow?(source: string, id: string, parent: string, name: string): PanelRow | undefined; // the check row of one item and check
  // Script steps, optional like the watch deps (a workspace always has both; a test can inject a fake). exec runs one argv command, never a shell; scriptDir is the working folder of one command, made for it.
  exec?(argv: string[], o: { cwd: string; timeoutMs: number }): ScriptHandle;
  scriptDir?(pid: string, branch: string, workdir: 'item' | 'none'): Promise<string>;
  costOf(agentId: string): number | undefined;
  reportsDir(pid: string): string;
  data(): string; // the workspace's data folder (absolute), where the spec catalog lives
  notice(text: string, pn?: boolean): void; // a chat line from Jarvis: no arbiter turn; pn marks the autoscale pool lines the Pipeline notices view filter hides
  arbiterNote?(text: string): void; // wakes the arbiter with a system note, the delivery a dirty watch auto-move line gets through onChanges: a dirty outcome of a server-applied script move (an escalation, a pause, a budget line) reaches the arbiter through it, never through the chat notice
  // Pool autoscale reads a metric collector of this workspace, read-only: its verdict ('ok', 'warn' or 'bad') and the id, label and value of every row, so a spec's actionRow can name either key. Undefined: the collector is missing or not allowed here; an object with no verdict but `poll` says the collector exists and its poll is 'stale' or 'failed'. The metric-collectors side never imports pipeline code.
  collectorReading?(name: string): { verdict?: MetricVerdict; poll?: 'stale' | 'failed'; rows?: { id: string; label: string; value: unknown }[] } | undefined;
  elsewhere?(name: string): string[]; // other workspaces with the same notes folder that already work on a pipeline of this name
  now?(): number;
  after?(ms: number, fn: () => void): () => void; // a timer that can be cancelled
  // The per-workspace mutex: every mutating api call of one workspace runs as one task of this chain, in call
  // order, so two advances can never interleave. Deadlock rules: (1) inside a chained task call only the raw
  // locals of this module (begin, settle, dispatch, advanceRaw, externalLineRaw, ...), never a chained api
  // method and never a chained facade of agents.ts: awaiting one there would wait for the current task itself.
  // (2) Wiring-internal cross-calls are raw: settle's rerun loop, externalLine and autoAdvance call advanceRaw,
  // and sweep stays a raw local. (3) Detached internal callers (a script handle's done, the drift and autoscale
  // ticks, the jobs onChanges) go through the chained api.
  chain?<T>(task: () => Promise<T>): Promise<T>;
};

const q = (s: string | undefined) => (s === undefined ? '' : JSON.stringify(s)); // item text is untrusted: quoted in prompts
const DRIFT_MS = 5_000; // how often the spec files of active pipelines are checked for a change (auto-reload)

export function createPipelines(d: PipelineDeps) {
  const now = d.now ?? Date.now;
  const after = d.after ?? ((ms, fn) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); });
  const chained = d.chain ?? (async <T>(task: () => Promise<T>) => task()); // identity default: the tests without a chain stay single-threaded
  const states = new Map<string, PipelineState>();
  const warned = new Map<string, number>(); // pid -> the progressAt a no-progress notice was posted for (in memory)
  let looping = false;
  // Every 10 minutes while a pipeline works: one notice per stall, never a pause.
  function tick() {
    for (const st of states.values()) if (stalled(st, now()) && warned.get(st.pid) !== st.progressAt) {
      warned.set(st.pid, st.progressAt);
      d.notice(`no progress: pipeline ${st.pid} has had no item done for 6 hours, with ${st.counts.inFlight} in progress. Nothing was paused; call pipeline_status("${st.pid}").`);
    }
  }
  function watchStall() {
    if (looping) return;
    looping = true;
    const next = () => after(10 * 60_000, () => {
      tick();
      if ([...states.values()].some((st) => st.status === 'running' || st.status === 'paused')) next(); else looping = false;
    });
    next();
  }
  const get = (pid: string) => {
    const st = states.get(pid);
    if (!st) throw new Error(`no pipeline "${pid}" in this workspace; running: ${[...states.keys()].join(', ') || 'none'}`);
    return st;
  };
  // The autoscale override layer of this workspace (pipeline-overrides.json in its data folder), keyed by spec name: a restart with a new pid keeps the entry, two workspaces sharing a spec stay independent. The spec file is never written.
  const specNameOf = (st: PipelineState) => basename(st.file ?? st.pid, '.yaml');
  const overrideFile = () => overridesFile(d.data());
  const entryOf = (st: PipelineState): PipelineOverride | undefined => readOverrides(overrideFile())[specNameOf(st)];
  // The effective autoscale values of one pipeline: the spec section, overridden key by key by the workspace entry. One place (effectiveAutoscale); the tick, the timer and the dialog payload all read this.
  const effectiveOf = (st: PipelineState) => effectiveAutoscale(st.spec.pool_autoscale, entryOf(st));
  // Folds one event into the state (also at restore()).
  const fold = (ev: PipelineEvent) => {
    if (ev.type === 'pipeline_started') (states.set(ev.pid, apply(undefined, ev)), watchStall(), watchDrift());
    else { const st = states.get(ev.pid); if (st) apply(st, ev); }
    if (ev.type === 'pipeline_advanced') autoDone.add(`${ev.pid}\0${ev.item}\0${ev.agent}`);
  };
  const autoDone = new Set<string>(); // pid, item and agent of every auto-advanced move, rebuilt from the log: a later pipeline_advance for it is answered, not refused
  const commit = (evs: PipelineEvent[]) => { for (const ev of evs) { d.emit(ev.type, ev); fold(ev); } syncChecks(); syncAutoscale(); d.changed?.(); };

  // Chat: one short line per event that needs the user (an escalation, a budget notice, the end of a pipeline). Plain moves, and pause, resume, stop and reload by the user, say nothing: the panel shows the state and pipeline_status gives the table. pn: the autoscale pool lines, the only ones the Pipeline notices view filter hides.
  function announce(st: PipelineState, was: PipelineState['status'], lines: string[], pn = false) {
    if (st.status === 'done' && was !== 'done') {
      const c = st.counts, open = Object.values(st.items).filter((i) => i.state === 'escalated').map((i) => `${i.item.id} (${i.step}): ${i.reason ?? 'escalated'}`);
      lines.push(`pipeline ${st.pid} finished: ${c.done} done, ${c.skipped} skipped, ${c.escalated} escalated${open.length ? `; ${open.join('; ')}` : ''}`);
    }
    if (lines.length) d.notice(lines.join('\n'), pn);
  }

  // The prompt of a step for an item: placeholders filled from state, item text quoted.
  function task(st: PipelineState, item: Item, branch: string, step: string, it?: ItemState): StepSpawn {
    const s = st.spec.steps[step], n = it?.attempts[step] ?? 1;
    const vars: Record<string, string> = {
      'item.id': q(item.id), 'item.title': q(item.title), 'item.link': q(item.link), 'item.payload': q(item.payload),
      'item.slug': itemSlug(item),
      attempt: String(n), max: String(s.max_attempts), branch, base: st.spec.base, reports_dir: st.spec.reports_dir ?? d.reportsDir(st.pid),
      last_report: it?.lastReport ?? '', ref: it?.ref ?? '', rerun: String(it?.rerunCount ?? 0), prev_refs: (it?.prevRefs ?? []).join(', ') || 'none', history: (it?.history ?? []).map((h) => `${h.step}:${h.verdict}`).join(', ') || 'none',
    };
    const prompt = (s.prompt ?? '').replace(/\{\{([a-z_.]+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));
    return { name: s.agent?.name ?? step, task: prompt, ...(s.system_prompt && { stepPrompt: s.system_prompt }), role: s.agent?.role, effort: s.agent?.effort, workdir: s.workdir, pid: st.pid, branch };
  }

  // Names the pipeline cannot see itself: integration branches, branches of other pipelines and branches git already has.
  const taken = (b: string) => [...states.values()].some((o) => refClash(b, integrationBranch(o.pid)) || Object.values(o.items).some((i) => refClash(i.branch, b))) || !!d.branchTaken?.(b);
  const SEEN_CAP = 200;
  // The prompt of the intake agent: {{seen}} lists the ids already taken (the last SEEN_CAP, quoted: ids are untrusted), {{goal}} the goal.
  function intakeTask(st: PipelineState): StepSpawn {
    const src = st.spec.source;
    if (src.kind !== 'agent') throw new Error(`pipeline ${st.pid} has no intake agent`);
    const ids = [...Object.keys(st.items), ...st.queue.map((i) => i.id)], shown = ids.slice(-SEEN_CAP);
    const seen = ids.length ? `${shown.map(q).join(', ')}${ids.length > shown.length ? ` (and ${ids.length - shown.length} earlier ones)` : ''}` : 'none';
    const vars: Record<string, string> = { seen, goal: String(st.spec.goal.done) };
    return { name: src.agent?.name ?? 'intake', task: src.prompt.replace(/\{\{([a-z_.]+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m)), role: src.agent?.role, effort: src.agent?.effort, workdir: 'none', pid: st.pid, branch: '' };
  }

  type Info = NonNullable<ReturnType<NonNullable<PipelineDeps['agentInfo']>>>;
  type Want = { role?: string; effort?: string; stepPrompt?: string };
  // The role each step or intake agent of this controller was spawned under; empty for an agent restored from the log, whose role this process never saw.
  const spawnedAs = new Map<string, string | undefined>();
  // The agent was set up for what the step asks now: same role, effort and step system prompt (strict: an agent with the text does not serve a step without it, nor the reverse). A restored agent whose role is unknown matches any role, as before the role existed.
  const matches = (id: string, i: Info, sp: Want) => (!sp.effort || i.effort === sp.effort) && (i.stepPrompt ?? '') === (sp.stepPrompt ?? '') && (!sp.role || !spawnedAs.has(id) || spawnedAs.get(id) === sp.role);
  const fits = (id: string, i: Info, sp: Want) => !!d.send && i.idle && matches(id, i, sp);
  // True when an idle parked agent that fits could take the item at the step: no new agent would start.
  // `used` holds the agents promised to an earlier item of the same refill: one parked agent serves one item.
  const reusable = (st: PipelineState, step: string, item: string, used?: Set<string>) => {
    const s = st.spec.steps[step], a = { ...s?.agent, stepPrompt: s?.system_prompt }, id = pick(st, step, item).find((x) => { const i = d.agentInfo?.(x); return !used?.has(x) && !!i && fits(x, i, a); });
    if (id) used?.add(id);
    return !!id;
  };
  // Parked agents the user stopped or deleted leave the pool at once, so they hold no slot.
  function sweep() { // the agents are already stopped or deleted: only the pool is told, nothing is stopped again
    for (const st of states.values()) release(st, Object.values(st.parked).flat().filter((id) => !d.agentInfo?.(id)), 'rotated', false);
  }
  // The agent for an item at a step: a parked one of the step's pool when one fits (idle, same model and effort), else a new one. A parked agent that is gone or stopped is dropped from the pool.
  async function begin(st: PipelineState, item: string, sp: StepSpawn, step: string, leaving = 0): Promise<string> {
    const candidates = pick(st, step, item);
    for (const id of candidates) {
      const i = d.agentInfo?.(id);
      if (!i) { release(st, [id], 'rotated'); continue; }
      if (!fits(id, i, sp)) continue;
      try { await d.send?.(id, `New item. The previous item is closed: do not continue it, and do not read or change its files. Use ${i.cwd || 'your working directory'} as the working directory for repository changes; paths and scripts named in the task or system prompt stay allowed, including the places they write their output.\n\n${sp.task}`); return id; } catch { release(st, [id], 'rotated'); }
    }
    if (candidates.length) { const hit = capHit(st, 1, leaving); if (hit) throw new Error(hit); } // the caps were checked as if a parked agent would take the item: it did not, so a new agent needs room
    const id = await d.spawn(sp);
    spawnedAs.set(id, sp.role);
    return id;
  }
  // Parked agents leave the pool: logged, then stopped (their spend since the last booking goes with the event).
  function release(st: PipelineState, ids: string[], reason: 'rotated' | 'item' | 'reload' | 'ended', stop = true) {
    for (const id of [...ids]) {
      if (!Object.values(st.parked).some((l) => l.includes(id))) continue; // already released
      commit([{ type: 'pipeline_agent_released', pid: st.pid, agent: id, reason, costUsd: unbooked(st, id, d.costOf(id)) || undefined, at: now() }]);
      if (stop) stopQuiet(id);
    }
  }
  const releaseAll = (st: PipelineState, reason: 'ended' | 'reload') => release(st, Object.values(st.parked).flat(), reason);
  // An item with its own worktree ended: the agents parked for it go before the worktree does.
  const releaseItem = (st: PipelineState, item: string) => release(st, Object.entries(st.parked).filter(([step]) => st.spec.steps[step]?.workdir === 'item').flatMap(([, l]) => l).filter((a) => servedBy(st, a).at(-1) === item), 'item');

  // The command of a script step, one handle per item in flight, so stop() and the pipeline's own end can kill what runs. `it` is the item's state as the move entering the step leaves it (the start step passes none: a fresh item has no history).
  const handles = new Map<string, ScriptHandle>();
  async function startScript(st: PipelineState, item: Item, branch: string, stepName: string, it?: ItemState): Promise<void> {
    const step = st.spec.steps[stepName]!, timeoutS = step.timeout_s ?? getPipelinesConfig().defaults.scriptTimeoutS;
    const vars: Record<string, string> = {
      'item.id': item.id, 'item.title': item.title, 'item.link': item.link ?? '', 'item.payload': item.payload ?? '', 'item.slug': itemSlug(item),
      attempt: String(it?.attempts[stepName] ?? 1), branch, base: st.spec.base, pid: st.pid,
      reports_dir: st.spec.reports_dir ?? d.reportsDir(st.pid), last_report: it?.lastReport ?? '', ref: it?.ref ?? '', prev_refs: (it?.prevRefs ?? []).join(', ') || 'none',
    };
    const argv = step.command!.map((w) => w.replace(/\{\{([a-z_.]+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m))); // a placeholder fills one whole word: item text reaches argv, never a shell
    const key = `${st.pid}\0${item.id}`;
    const old = handles.get(key);
    if (old) { handles.delete(key); old.kill(); } // a reroute back into the step while its command runs: the old command dies, its late result is stale below, and the handle map must name the command that runs
    const cwd = await d.scriptDir!(st.pid, branch, step.workdir);
    const h = d.exec!(argv, { cwd, timeoutMs: timeoutS * 1000 });
    handles.set(key, h);
    void h.done.then(async (run) => {
      try {
        if (handles.get(key) !== h) return; // a newer command took the item over: this result is stale, only its folder goes below
        handles.delete(key);
        const cur = itemOf(st, item.id);
        if (!cur || cur.step !== stepName || cur.state !== 'in_flight') return; // moved by hand while the command worked: the result is stale, the log below is what stays
        if (st.status !== 'running' && st.status !== 'paused') return; // stopped or ended (stop or the goal end kills the child): the item stays where it is
        const dir = st.spec.reports_dir ?? d.reportsDir(st.pid);
        let log: string | undefined;
        try {
          mkdirSync(dir, { recursive: true });
          log = join(dir, `${branch.replace(/^hatari\//, '').replace(/\//g, '-')}.${stepName}.log`); // the branch carries the -2, -3 a same-titled pair gets, so two items never share a log
          const text = run.stderr ? `${run.stdout}${run.stdout.endsWith('\n') || !run.stdout ? '' : '\n'}[stderr]\n${run.stderr}` : run.stdout;
          writeFileSync(log, text.slice(-256 * 1024)); // evidence for a reader, capped to a tail: an unwritable folder must not eat the move
        } catch { log = undefined; }
        const c = classifyScript(run);
        const one = (k: string) => { const v = reportLines(run.stdout, k).at(-1); return v && !/\s/.test(v) ? v : undefined; }; // REPORT and REF are one word each: a path, an external id
        const from = stepName;
        let out = '', threw: string | undefined;
        try {
          out = await api.advance({ pipeline: st.pid, item: item.id, verdict: c.verdict, report: one('REPORT'), ref: one('REF'), signature: c.signature, ...(run.code !== null && !run.timedOut && !run.error && { exit: run.code }), ...(log && { log }) });
        } catch (e) { threw = (e as Error).message; } // a pause came back as a return with its ESCALATE line, not as a throw; a throw leaves the item at this step, as any interrupted step agent does
        const moved = itemOf(st, item.id);
        if (moved && (moved.step !== from || moved.state !== 'in_flight')) commit([{ type: 'pipeline_advanced', pid: st.pid, item: item.id, step: from, to: moved.step, source: 'auto', at: now() }]);
        if (threw || /ESCALATE:|budget:/.test(out)) // a dirty outcome wakes the arbiter the way a dirty watch auto-move does: the same system note, the same [pipeline] line with the move output
          d.arbiterNote?.(`[pipeline ${st.pid}] ${JSON.stringify(item.id)} step ${stepName}: the command ${run.error ? 'failed to start' : run.timedOut ? 'hit its timeout' : `ended with exit ${run.code}`}.${threw ? ` The server could not apply the move: ${threw}.` : ''}${out ? `\n${out}` : ''}`);
      } finally {
        if (step.workdir === 'none') try { rmSync(cwd, { recursive: true, force: true }); } catch {} // the folder was made for this one command and goes on every exit path
      }
    }).catch((e) => { // a throw from the log write, the commit or the note inside then is an unhandled rejection otherwise: it reaches the arbiter like a dirty move, never kills the server
      try { d.arbiterNote?.(`[pipeline ${st.pid}] ${JSON.stringify(item.id)} step ${stepName}: the server failed to apply the command result: ${(e as Error).message}`); } catch {}
    });
  }

  // Fills free slots and ends the pipeline at its goal. A new item is added only after its first step agent started.
  async function settle(pid: string): Promise<string[]> {
    const st = get(pid), notes: string[] = [];
    sweep();
    // Skipped items waiting for a slot are rerun first, before the queue and the source.
    for (let h = st.reruns[0]; h && st.status === 'running' && slotFree(st); h = st.reruns[0]) {
      // inner: only the move lines come back; the caller of settle announces and writes the closing lines. A failed spawn pauses with the rerun still waiting, so the resume tries again.
      try { notes.push(...(await advanceRaw({ pipeline: pid, item: h.item, resolve: h.resolve, rerun: true, ...(h.ref !== undefined && { ref: h.ref }), ...(h.refReuse && { ref_reuse: true }) }, true)).split('\n')); } catch (e) {
        const note = `rerun of ${h.item} dropped, it stays ${st.items[h.item]?.state ?? 'skipped'}: ${(e as Error).message}`;
        commit([{ type: 'pipeline_rerun_dropped', pid, item: h.item, note, at: now() }]);
        notes.push(`ESCALATE: ${note}`);
      }
      if (st.reruns[0] === h) break; // the call left it queued (a failed start paused the pipeline): do not loop
    }
    const used = new Set<string>(), r = refill(st, now(), taken, (step, item) => reusable(st, step, item, used));
    for (const ev of r.events) {
      if (ev.type === 'pipeline_item_added') {
        const start = st.spec.steps[st.spec.start];
        if (start?.kind === 'script') {
          try { await startScript(st, ev.item, ev.branch, st.spec.start); } catch (e) {
            const note = `Paused after a failed start: could not start item ${ev.item.id}: ${(e as Error).message}`;
            commit([{ type: 'pipeline_stopped', pid, reason: 'paused', note, at: now() }]);
            notes.push(`ESCALATE: ${note}`);
            break;
          }
        } else if (!isSerial(st, st.spec.start)) try { ev.agent = await begin(st, ev.item.id, task(st, ev.item, ev.branch, st.spec.start), st.spec.start); } catch (e) { // a serial start step queues the item: dispatch gives it an agent
          // Nothing would start the item later: pause with the error as the note, so it shows in the chat and resume tries again.
          const note = `Paused after a failed start: could not start item ${ev.item.id}: ${(e as Error).message}`;
          commit([{ type: 'pipeline_stopped', pid, reason: 'paused', note, at: now() }]);
          notes.push(`ESCALATE: ${note}`);
          break;
        }
      }
      if (ev.type === 'pipeline_stopped' && (ev.reason === 'goal' || ev.reason === 'exhausted')) ev.costUsd = liveCost(st);
      commit([ev]);
      if (ev.type === 'pipeline_stopped' && ev.note) notes.push(`ESCALATE: ${ev.note}`); // a cap or another reason paused it
      if (ev.type === 'pipeline_stopped' && (ev.reason === 'goal' || ev.reason === 'exhausted')) { for (const it of Object.values(st.items)) if (it.state === 'in_flight' && it.agent) stopQuiet(it.agent); if (st.intake) stopQuiet(st.intake); for (const [k, h] of handles) if (k.startsWith(`${pid}\0`)) h.kill(); releaseAll(st, 'ended'); } // a running command dies with the pipeline, as with a stop: it would otherwise outlive the goal by up to its timeout
    }
    if (r.intake && st.status === 'running' && !st.intake) { // an agent source: one intake agent fetches the next item
      try { const intake = await d.spawn(intakeTask(st)); spawnedAs.set(intake, st.spec.source.kind === 'agent' ? st.spec.source.agent?.role : undefined); commit([{ type: 'pipeline_source', pid, agent: intake, at: now() }]); } catch (e) {
        const note = `Paused after a failed start: could not start the intake agent: ${(e as Error).message}`;
        commit([{ type: 'pipeline_stopped', pid, reason: 'paused', note, at: now() }]);
        notes.push(`ESCALATE: ${note}`);
      }
    }
    await dispatch(st, notes);
    return notes;
  }
  // Gives the head of each serial step's queue an agent, when the step is free; an escalated item ahead in the line keeps its slot but no agent, so the step goes on. A paused pipeline holds its queue (dispatchPlan is empty). A cap or a failed start pauses, and the resume dispatches again.
  async function dispatch(st: PipelineState, notes: string[]) {
    const pause = (why: string) => { const note = /^could not start/.test(why) ? `Paused after a failed start: ${why}` : `Paused at ${why}`; commit([{ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note, at: now() }]); notes.push(`ESCALATE: ${note}`); };
    for (const { item, step } of dispatchPlan(st)) {
      const it = itemOf(st, item)!, hit = capHit(st, reusable(st, step, item) ? 0 : 1);
      if (hit) return pause(hit);
      let agent: string;
      try { agent = await begin(st, item, task(st, it.item, it.branch, step, it), step); } catch (e) { return pause(`could not start step ${step} for item ${item}: ${(e as Error).message}`); }
      commit([{ type: 'pipeline_dispatched', pid: st.pid, item, step, agent, at: now() }]);
    }
  }
  const stopQuiet = (id: string) => { void d.stop(id).catch((e) => logLine(`stop of ${id}: ${(e as Error).message}`)); }; // already stopped or deleted
  // The spend of the step agents still in flight, known now: logged with the stop that ends them, so it is not lost.
  const liveCost = (st: PipelineState) => Object.values(st.items).reduce((n, it) => n + (it.state === 'in_flight' && it.agent ? unbooked(st, it.agent, d.costOf(it.agent)) ?? 0 : 0), st.intake ? d.costOf(st.intake) ?? 0 : 0) || undefined;

  // Reads and parses the spec a start names; a file list is read once, here: the snapshot holds the items.
  function load(ref: string) {
    const r = resolveSpec(ref, d.data()), spec = r.spec;
    const file = spec.source.kind === 'list' ? spec.source.file : undefined;
    if (file) {
      const text = readPlain(file, 8 * 1024 * 1024);
      r.hash = hashOf(r.text + '\0' + text); // an items file edit changes the hash too, so a reload picks it up
      const items = text.split('\n').flatMap((l, i) => { // i + 1 is the line number: blank lines count
        if (!l.trim()) return [];
        let json: unknown;
        try { json = JSON.parse(l); } catch { throw new Error(`${file} line ${i + 1}: not valid JSON`); }
        const r = itemSchema.safeParse(json);
        if (!r.success) throw new Error(`${file} line ${i + 1}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`);
        return [r.data];
      });
      if (items.length > maxItems()) throw new Error(`list file has ${items.length} items, at most ${maxItems()} (limits.maxItems of pipelines.json)`);
      const dup = items.find((it, i) => items.findIndex((o) => o.id === it.id) !== i);
      if (dup) throw new Error(`${file}: duplicate id "${dup.id}"`);
      spec.source = { kind: 'list', items };
    }
    return r;
  }
  // A pipeline starts only when every status source of its watch steps can be used here now: an item would otherwise stop at its watch step.
  function checkSources(spec: Spec) {
    for (const [n, st] of Object.entries(spec.steps)) if (st.kind === 'watch') {
      try {
        if (!d.checkSource) throw new Error('this workspace has no status sources');
        d.checkSource(st.status_source!);
      } catch (e) { throw new Error(`step "${n}" waits on status source "${st.status_source}", which cannot be used here: ${(e as Error).message}`); }
    }
  }
  // Every script step needs the exec and scriptDir deps: a workspace without them cannot run one command.
  function checkScripts(spec: Spec) {
    for (const [n, st] of Object.entries(spec.steps)) if (st.kind === 'script' && (!d.exec || !d.scriptDir)) throw new Error(`step "${n}" runs a command, which this workspace cannot do`);
  }
  // Every check of the spec must be usable here now. The id is checked with a sample item when it does not depend on `{{ref}}` (known only once an item has an external id) and the sample is a real id: an inline list item or the first counter id. An agent source (or a list without items here) has none: enlistCheck tells a refused id per item.
  function checkChecks(spec: Spec) {
    const sample: Item | undefined = spec.source.kind === 'list' ? spec.source.items?.[0] : spec.source.kind === 'counter' ? { id: `${spec.pipeline}-1`, title: spec.pipeline } : undefined;
    for (const [n, c] of Object.entries(spec.checks ?? {})) {
      try {
        if (!d.checks) throw new Error('this workspace has no status sources');
        const same = Object.values(spec.checks ?? {}).filter((o) => o.source === c.source).length;
        d.checks.check(c.source, { id: c.id.includes('{{ref}}') || !sample ? undefined : checkId(c.id, { item: sample, pid: spec.pipeline }), everyS: c.every ? everyS(c.every) : undefined, ids: spec.pool * same });
      } catch (e) { throw new Error(`check "${n}" reads status source "${c.source}", which cannot be used here: ${(e as Error).message}`); }
    }
  }
  // The check rows each live item should have now: an item in flight or escalated of a pipeline that has not ended, in a step the check covers, with a non-empty id (a `{{ref}}` check waits for the item's ref).
  type CheckWant = { source: string; id: string; parent: string; name: string; everyS?: number };
  const wanted = (): Map<string, CheckWant> => {
    const out = new Map<string, CheckWant>();
    for (const st of states.values()) {
      if (st.status === 'done' || st.status === 'stopped') continue;
      for (const it of Object.values(st.items)) {
        if (it.state !== 'in_flight' && it.state !== 'escalated') continue;
        for (const [name, c] of Object.entries(st.spec.checks ?? {})) {
          if (c.steps && !c.steps.includes(it.step)) continue;
          const id = checkId(c.id, { item: it.item, pid: st.pid, ref: it.ref });
          if (id) { const parent = itemKey(st.pid, it.item.id); out.set(`${parent}\0${name}`, { source: c.source, id, parent, name, everyS: c.every ? everyS(c.every) : undefined }); }
        }
      }
    }
    return out;
  };
  // Called once after a restore, never after a commit (a row the user cleared or unwatched stays gone): gives every item waiting at a watch step its watch row back when it has none (the rows come from the panel, which caps them). A refused source is skipped: the next sync tries again.
  function syncWatches() {
    if (!d.watch || !d.watching) return;
    for (const st of states.values()) {
      if (st.status === 'done' || st.status === 'stopped') continue;
      for (const it of Object.values(st.items)) {
        if ((it.state !== 'in_flight' && it.state !== 'escalated') || st.spec.steps[it.step]?.kind !== 'watch' || !it.ref) continue;
        const source = st.spec.steps[it.step].status_source!;
        if (!d.watching(source, it.ref)) { try { d.watch(source, it.ref, it.item.title, itemKey(st.pid, it.item.id)); } catch {} }
      }
    }
  }
  // Brings the check rows in line with the state: adds what an item needs, drops what it no longer needs (done, skipped, stopped, moved out of the check's steps, a check or ref that changed, a pipeline that ended). A refused row is told once. Called after every logged event and after a restore.
  const live = new Map<string, CheckWant>(), told = new Set<string>();
  function syncChecks() {
    if (!d.checks) return;
    const want = wanted(), polls = new Set<string>();
    for (const [k, w] of live) {
      const n = want.get(k);
      if (!n || n.source !== w.source || n.id !== w.id || n.everyS !== w.everyS) { try { d.checks.drop(w.parent, w.name); } catch {} live.delete(k); }
    }
    for (const [k, w] of want) {
      if (live.has(k)) continue;
      try { d.checks.enlist(w.source, w.id, w.parent, w.name, w.everyS); live.set(k, w); polls.add(w.source); told.delete(k); }
      catch (e) { if (!told.has(k)) { told.add(k); d.notice(`check ${JSON.stringify(w.name)} of ${JSON.stringify(w.parent.slice(w.parent.indexOf('/') + 1))} is not shown: ${(e as Error).message}`); } }
    }
    for (const k of told) if (!want.has(k)) told.delete(k);
    for (const p of polls) { try { d.checks.poll(p); } catch {} }
  }
  // Replaces the snapshot with the spec file as it is now. Only the drift tick calls it (reason: 'auto'): the manual reload control is gone. Refused (409) for an ended pipeline, one without a file, a file that names another pipeline, and a change an item or queue in the way forbids; an unreadable or invalid file throws without a status. The tick records such a failure instead of throwing.
  async function reload(st: PipelineState, reason?: 'auto'): Promise<string> {
    const refuse = (m: string) => Object.assign(new Error(m), { status: 409 });
    if (st.status === 'done' || st.status === 'stopped') throw refuse(`pipeline ${st.pid} is ${st.status}: start it again instead`);
    if (!st.file) throw refuse(`pipeline ${st.pid} has no spec file to reload`);
    const loaded = load(st.file), { spec, hash } = loaded;
    if (hash === st.specHash) return `${st.pid}: the file has not changed since start; nothing to reload`;
    checkSources(spec); checkChecks(spec); checkScripts(spec);
    if (spec.pipeline !== st.spec.pipeline) throw refuse(`the file now names the pipeline ${JSON.stringify(spec.pipeline)}, not ${JSON.stringify(st.spec.pipeline)}: start it as a new pipeline`);
    const gone = Object.values(st.items).find((it) => (it.state === 'in_flight' || it.state === 'escalated') && !Object.hasOwn(spec.steps, it.step));
    if (gone) throw refuse(`cannot reload: item ${gone.item.id} is in step ${gone.step}, which the file no longer has`);
    const kind = Object.values(st.items).find((it) => (it.state === 'in_flight' || it.state === 'escalated') && spec.steps[it.step].kind !== st.spec.steps[it.step].kind);
    for (const [step, old] of Object.entries(st.spec.steps)) {
      const n = Object.values(st.items).filter((it) => it.step === step && queued(st, it)).length;
      if (old.agent?.serial && !spec.steps[step]?.agent?.serial && n) throw refuse(`cannot reload: step ${step} has ${n} queued items and the file removes serial`);
    }
    if (kind) throw refuse(`cannot reload: step ${kind.step} holds item ${kind.item.id} and the file changes it from ${st.spec.steps[kind.step].kind} to ${spec.steps[kind.step].kind}`);
    const was = st.status, old = st.spec;
    commit([{ type: 'pipeline_reloaded', pid: st.pid, spec, specVersion: spec.version, specHash: hash, ...(reason && { reason }), at: now() }]);
    // Agents parked for a step whose reuse, agent or workdir changed or went: they were set up for the old spec.
    const key = (s?: Spec['steps'][string]) => (reuseOf(s) ? JSON.stringify([s?.agent?.name, s?.agent?.role, s?.agent?.effort, s?.workdir, s?.system_prompt]) : '');
    release(st, Object.entries(st.parked).filter(([step, l]) => l.length && key(spec.steps[step]) !== key(old.steps[step])).flatMap(([, l]) => l), 'reload');
    const notes = await settle(st.pid);
    announce(st, was, notes.filter((l) => l.startsWith('ESCALATE:')));
    return [`reloaded ${st.pid} from ${st.file}`, ...versionWarn(loaded.spec, loaded.text), ...notes].join('\n');
  }

  // The drift check: every DRIFT_MS while a pipeline runs or is paused, each active pipeline's spec file is hashed (with a list source's items file); a changed file is applied at once as reload(st, 'auto'). An unreadable, invalid or refused file keeps the running snapshot and the reason sits in `driftFail` (shown by drift()) until the file is fixed or matches again.
  const driftFail = new Map<string, string>(); // pid -> why the changed spec file was not applied (in memory)
  async function tickDrift() {
    for (const st of states.values()) {
      if (st.status !== 'running' && st.status !== 'paused') { driftFail.delete(st.pid); continue; }
      if (!st.file || !st.specHash) continue;
      let loaded: ReturnType<typeof load>;
      try { loaded = load(st.file); } catch (e) { driftFail.set(st.pid, (e as Error).message); continue; }
      if (loaded.hash === st.specHash || hashOf(loaded.text) === st.specHash) { driftFail.delete(st.pid); continue; } // unchanged; the second hash is the old format: the YAML alone
      try { await reload(st, 'auto'); driftFail.delete(st.pid); } catch (e) { driftFail.set(st.pid, (e as Error).message); }
    }
  }
  let drifting = false;
  function watchDrift() {
    if (drifting) return;
    drifting = true;
    const next = () => after(DRIFT_MS, () => {
      void chained(() => tickDrift()).catch(logLine);
      if ([...states.values()].some((st) => st.status === 'running' || st.status === 'paused')) next(); else { drifting = false; driftFail.clear(); }
    });
    next();
  }

  // Pool autoscale (spec section pool_autoscale): one timer per running pipeline whose section is active, like the drift tick on `after`. Each tick reads the named metric collectors (read-only) and applies one scale decision as the same pipeline_pool event with source: 'auto', so the effective pool stays the single value everywhere. Every entry names an actionRow; a row the collector does not print is a broken spec or script: the tick pauses the pipeline with an ESCALATE line, the same loud pause a cap or a failed start takes (the rows are only knowable at runtime, so no start check can catch it). Every tick that does not grow the pool leaves one compact server.log line (pipeline, decision, pool, reason). Every grow posts one chat line with the move; the first tick of each hold or shrink episode writes its pipeline_pool event with the reason and posts one chat line with it (a shrink line ends with the pool move, grow-style), a tick whose action differs from the episode's last announced one (hold -> shrink, shrink -> hold) posts its own line and reason event with the new wording, ticks that repeat the announced action only log, and the episode ends when growth resumes (one log line, never a note). A manual set suspends autoscale (apply marks it) until setPoolAuto() hands control back.
  const autoTimers = new Map<string, () => void>(); // pid -> cancel its tick timer
  const autoFail = new Map<string, string>(); // pid -> why the last tick held the pool (a missing collector, a refused growth, a broken or holding row): shown by autoNote(), in memory like driftFail
  const autoSaid = new Map<string, 'hold' | 'shrink'>(); // pid -> the action whose wording the episode last posted, so a repeat stays quiet while a change of the action inside the episode speaks once with the new wording; cleared when a tick grows again and on resume, so a new episode speaks again
  async function tickAutoscale(pid: string) {
    const st = states.get(pid);
    if (!st || st.status !== 'running' || st.autoscale !== 'active' || !st.spec.pool_autoscale) return;
    const a = effectiveOf(st); // the effective values: the spec section, overridden by the workspace entry
    const calls = a.metrics.map((e) => ({ name: e.name, ...d.collectorReading?.(e.name) }));
    const r = autoscaleStep(st.spec.pool, a, calls);
    if (r.rowMiss.length) {
      const note = `Paused at autoscale: collector ${r.rowMiss.join('; ')}; fix the spec's actionRow or the collector script, then resume`;
      logLine(`autoscale ${pid} pause pool ${st.spec.pool}: ${r.reason}`);
      commit([{ type: 'pipeline_stopped', pid, reason: 'paused', note, at: now() }]);
      announce(st, 'running', [`ESCALATE: ${note}`]);
      return;
    }
    const grew = r.pool !== undefined && r.pool > st.spec.pool;
    if (grew && d.checks) for (const [name, c] of Object.entries(st.spec.checks ?? {})) { // more items at once need more ids of the status source, as setPool checks
      try { d.checks.check(c.source, { ids: r.pool! * Object.values(st.spec.checks ?? {}).filter((o) => o.source === c.source).length }); }
      catch (e) {
        const why = `grow to ${r.pool} refused: ${(e as Error).message}`;
        autoFail.set(pid, why);
        logLine(`autoscale ${pid} hold pool ${st.spec.pool}: ${why}`);
        if (autoSaid.get(pid) !== 'hold') { autoSaid.set(pid, 'hold'); commit([{ type: 'pipeline_pool', pid, pool: st.spec.pool, source: 'auto', reason: why, at: now() }]); announce(st, 'running', [`autoscale holds the pool of ${pid}: ${why}`], true); }
        return;
      }
    }
    if (grew) {
      const from = st.spec.pool, to = r.pool!;
      const said = autoSaid.delete(pid);
      autoFail.delete(pid);
      if (said) logLine(`autoscale ${pid} grow pool ${from} -> ${to}: the holds are over`); // the end of a hold episode: one log line, never a note
      const was = st.status;
      commit([{ type: 'pipeline_pool', pid, pool: to, source: 'auto', at: now() }]);
      if (was === 'running') announce(st, was, [`autoscale grows the pool of ${pid}: ${from} -> ${to}`, ...(await settle(pid)).filter((l) => l.startsWith('ESCALATE:'))], true); // the grow line posts once per scale-up, and a grown pool starts items at once, as setPool does
      return;
    }
    const shrink = r.pool !== undefined && r.pool < st.spec.pool;
    const why = r.reason ?? 'every row says grow but the pool is at its max';
    logLine(`autoscale ${pid} ${shrink ? 'shrink' : 'hold'} pool ${st.spec.pool}${shrink ? ` -> ${r.pool}` : ''}: ${why}`);
    if (r.pool === undefined && !r.reason) { autoFail.delete(pid); autoSaid.delete(pid); return; } // steady at the max with every row saying grow (no pool, no reason), logged but never an episode, and healthy rows end a hold episode even without room to grow; a pool above a lowered max carries r.pool without a reason and goes on to its event
    if (shrink) autoFail.delete(pid); else autoFail.set(pid, why);
    const said = autoSaid.get(pid);
    if (said !== (shrink ? 'shrink' : 'hold')) {
      const move = shrink ? `, ${st.spec.pool} -> ${r.pool}` : ''; // read before the commit applies the event, as the grow line does
      autoSaid.set(pid, shrink ? 'shrink' : 'hold');
      commit([{ type: 'pipeline_pool', pid, pool: r.pool ?? st.spec.pool, source: 'auto', reason: why, at: now() }]);
      announce(st, 'running', [`autoscale ${shrink ? 'shrinks' : 'holds'} the pool of ${pid}: ${why}${move}`], true); // a shrink line ends with the pool move, grow-style
    } else if (shrink) commit([{ type: 'pipeline_pool', pid, pool: r.pool!, source: 'auto', reason: why, at: now() }]); // a repeated shrink inside an episode still lowers the pool at once
  }
  // After every logged event (and once after a restore): every pipeline with an active section and a status of running has a timer, no other one does.
  function syncAutoscale() {
    for (const st of states.values()) {
      const want = st.status === 'running' && st.autoscale === 'active' && !!st.spec.pool_autoscale;
      if (want === autoTimers.has(st.pid)) continue;
      if (!want) { autoTimers.get(st.pid)!(); autoTimers.delete(st.pid); autoFail.delete(st.pid); autoSaid.delete(st.pid); continue; }
      autoTimers.set(st.pid, after(effectiveOf(st).every * 1000, () => { autoTimers.delete(st.pid); void chained(() => tickAutoscale(st.pid)).catch(logLine); syncAutoscale(); }));
    }
  }
  // Paused to running again, then refill and dispatch. Shared by pipeline_start {resume} and the panel. Returns the lines for the arbiter. A cap or a failed start that still holds pauses again at once (an ESCALATE line). A budget pause does not: budgetCheck() fires only when spend crosses the limit, so after resume the pipeline runs on until a raised budget is crossed.
  async function resumeInner(st: PipelineState): Promise<string[]> {
    if (st.status !== 'paused') throw Object.assign(new Error(`pipeline ${st.pid} is ${st.status}, not paused`), { status: 409 });
    autoSaid.delete(st.pid); // a resume starts a fresh episode: the next holding or shrinking tick speaks once again
    commit([{ type: 'pipeline_stopped', pid: st.pid, reason: 'resumed', at: now() }]);
    watchStall(); watchDrift();
    const notes = await settle(st.pid);
    announce(st, 'paused', notes.filter((l) => l.startsWith('ESCALATE:')));
    return [`resumed ${st.pid}`, ...notes];
  }
  // A line under the status when the drift tick could not apply a changed spec file: the running snapshot stays and the reason shows. '' when the file was applied or matches again.
  function drift(st: PipelineState): string {
    if (st.status === 'done' || st.status === 'stopped') return '';
    const bad = driftFail.get(st.pid);
    return bad ? `\nfile changed but is invalid, running the old snapshot: ${bad}` : '';
  }
  // A line under the status when the last autoscale tick held the pool for a reason (a missing or stale collector, a refused growth, a holding or broken row). '' when the tick grew, shrank the pool or no autoscale runs. A missing actionRow row is louder still: that pause sits in the status itself, this note is only for holds.
  function autoNote(st: PipelineState): string {
    if (st.status === 'done' || st.status === 'stopped' || !st.spec.pool_autoscale || st.autoscale === 'suspended') return '';
    const bad = autoFail.get(st.pid);
    return bad ? `\nautoscale holds the pool: ${bad}` : '';
  }

  const waiting = (st: PipelineState, it: ItemState) => it.state === 'in_flight' && st.spec.steps[it.step]?.kind === 'watch'; // an item at a watch step waits on its ref
  // Starts watching the external id of an item entering a watch step (before the move is logged: a refusal changes nothing) and returns it. The id is the move's ref, or the one the item already has (not on a rerun: the old run is over).
  function bind(st: PipelineState, it: ItemState, step: string, given?: string, rerun?: boolean): string {
    const ref = given ?? (rerun ? undefined : it.ref), source = st.spec.steps[step].status_source!;
    if (!ref) throw new Error(`step ${step} waits on an external status: pass ref, the external id the agent reported`);
    for (const o of states.values()) if (o.status !== 'done' && o.status !== 'stopped') for (const x of Object.values(o.items)) if (x !== it && (x.state === 'in_flight' || x.state === 'escalated') && x.ref === ref && o.spec.steps[x.step]?.status_source === source) throw new Error(`ref ${JSON.stringify(ref)} is already waited on by item ${JSON.stringify(x.item.id)} of pipeline ${o.pid} (status source ${source})`);
    if (!d.watch) throw new Error('this workspace has no status sources');
    try { d.watch(source, ref, it.item.title, itemKey(st.pid, it.item.id)); } catch (e) { throw new Error(`step ${step}: status source ${source} refused ${JSON.stringify(ref)}: ${(e as Error).message}`); }
    return ref;
  }
  // The server verdict for a status change of an external id, tri-state like autoAdvance: false when no item waits on it (not pipeline work: the arbiter may watch the id itself, so the change must still reach it), true when an item waits at an arbiter: false watch step and the arbiter need not hear it (a status that is not final, or a final status the server applied itself, clean), and { line } when the arbiter must be woken with that line: a watch step the arbiter routes (what changed and, for a final status, the verdict it suggests with the exact call that confirms it), or a dirty auto-move (the move would escalate, a spawn on the target fails or pauses, api.advance throws, or the output carries an ESCALATE or budget line). The auto-move itself still happens here, whatever the verdict, so the caller must run every change through this before filtering.
  async function externalLineRaw(c: { source: string; id: string; to: string }): Promise<boolean | { line: string }> {
    for (const st of states.values()) {
      if (st.status === 'done' || st.status === 'stopped') continue;
      const it = Object.values(st.items).find((i) => waiting(st, i) && i.ref === c.id && st.spec.steps[i.step].status_source === c.source);
      if (!it) continue;
      const v = externalVerdict(c.to), head = `[pipeline ${st.pid}] ${JSON.stringify(it.item.id)} step ${it.step}: external status of ${JSON.stringify(c.id)} is ${JSON.stringify(c.to)}`;
      const arbiterLine = () => v ? `${head}. Suggested verdict ${v} (done is verified, failed or stopped is failed): check the details above, then confirm with pipeline_advance(pipeline: ${JSON.stringify(st.pid)}, item: ${JSON.stringify(it.item.id)}, verdict: ${JSON.stringify(v)}, ref: ${JSON.stringify(c.id)}).` : `${head}, not final: make no call yet.`;
      if (arbiterOf(st.spec, it.step)) return { line: arbiterLine() };
      if (!v) return true;
      const from = it.step; // apply() mutates the ItemState in place: capture before the move
      const dry = advance(st, { item: it.item.id, verdict: v, ref: c.id }, now());
      if (!dry.ok || dry.to === from || dry.events.length !== 1 || dry.escalations.length || dry.notices.length) return { line: arbiterLine() }; // dirty: the arbiter judges, as with arbiter routing
      let out = '', threw: string | undefined;
      const was = st.status; // the move itself may end the pipeline: a clean finish is quiet too
      try { out = await advanceRaw({ pipeline: st.pid, item: it.item.id, verdict: v, ref: c.id }); } catch (e) { threw = (e as Error).message; }
      const cur = itemOf(st, it.item.id);
      const moved = !!cur && (cur.step !== from || cur.state !== 'in_flight' || cur.ref !== c.id);
      if (moved) commit([{ type: 'pipeline_advanced', pid: st.pid, item: it.item.id, step: from, to: dry.to, source: 'auto', at: now() }]);
      const after = states.get(st.pid)!.status; // api.advance may have changed it: this very move can end the pipeline
      if (moved && !threw && !/ESCALATE:|budget:/.test(out) && (after === 'running' || (after === 'done' && was === 'running'))) return true; // 'done': the move finished the pipeline, its end is a chat line, no arbiter turn
      return { line: `${head}.${threw ? ` ${moved ? 'The server moved the item and then:' : 'The server could not apply the move:'} ${threw}.` : ''}${out ? `\n${out}` : ''}` };
    }
    return false;
  }

  // A step agent could not start (a cap, the workspace cost ceiling, a worktree error): the move itself is not logged (a pool release by begin() may be), so the item stays at its step. Pause with the reason, as settle() does. The move exists only in the arbiter's context, so the note carries the exact call to repeat after resume.
  function pauseOnSpawn(st: PipelineState, was: PipelineState['status'], reason: string, call: object): string {
    const note = `Paused after a failed start: ${reason}; resume the pipeline, then repeat: pipeline_advance(${JSON.stringify(Object.fromEntries(Object.entries(call).filter(([, v]) => v !== undefined)))})`;
    commit([{ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note, at: now() }]);
    announce(st, was, [`ESCALATE: ${note}`]);
    return `ESCALATE: ${note}`;
  }

  // The "item" name that routes the report of the intake agent of an agent source.
  const SOURCE = '@source';
  // The "item" name for a new item the arbiter adds by hand to a running pipeline of any source; it waits in the queue when the pool is full.
  const ADD = '@add';
  async function advanceAdd(a: { pipeline: string; new_item?: Item; position?: number | 'front' | 'end' }): Promise<string> {
    if (!a.new_item) throw new Error(`${ADD} needs new_item: {id, title, link?, payload?, ticket?}`);
    const st = get(a.pipeline), was = st.status, r = queueItem(st, a.new_item, now(), a.position);
    if (!r.ok) throw new Error(r.error);
    commit(r.events);
    const settled = await settle(st.pid), head = settled.filter((l) => l.startsWith('ESCALATE:'));
    announce(st, was, head);
    const msg = itemOf(st, a.new_item.id) ? 'added' : st.status === 'paused' ? 'queued: starts on resume' : 'queued: it starts when the pool has room';
    return [`ok: item ${a.new_item.id} ${msg}`, ...settled, ...(!head.length && st.status === 'running' ? [QUIET] : [])].join('\n');
  }
  async function advanceSource(a: { pipeline: string; new_item?: Item; exhausted?: boolean; verdict?: Verdict; agent?: string }): Promise<string> {
    const st = get(a.pipeline), prev = st.intake, was = st.status;
    const r = intake(st, { agent: a.agent, verdict: a.verdict, item: a.new_item, exhausted: a.exhausted, costUsd: prev ? d.costOf(prev) : undefined }, now(), taken);
    if (!r.ok) throw new Error(r.error);
    try {
      for (const ev of r.events) if (ev.type === 'pipeline_item_added') {
        if (st.spec.steps[st.spec.start].kind === 'script') await startScript(st, ev.item, ev.branch, st.spec.start); // a script start step runs the command, no agent
        else if (!isSerial(st, st.spec.start)) ev.agent = await begin(st, ev.item.id, task(st, ev.item, ev.branch, st.spec.start), st.spec.start); // the first step agent starts before the item is logged: a failed spawn pauses and the move is not logged
      }
    }
    catch (e) { return pauseOnSpawn(st, was, `could not start the first step of the new item: ${(e as Error).message}`, a); }
    commit(r.events);
    if (prev) stopQuiet(prev);
    const settled = st.status === 'paused' || st.status === 'running' ? await settle(st.pid) : [];
    const out = [`ok: ${SOURCE} ${r.note}`, ...r.escalations, ...settled];
    if (st.status === 'done') out.push(`pipeline ${st.pid} finished: ${st.counts.done} done, ${st.counts.skipped} skipped`);
    const head = [...r.escalations, ...settled.filter((l) => l.startsWith('ESCALATE:'))];
    if (!head.length && st.status === 'running') out.push(QUIET);
    announce(st, was, head);
    return out.join('\n');
  }

  // The raw bodies of the mutating api methods: they run as one chained task each (see the deadlock rules at `chained`).
  async function startRaw(a: { spec?: string; pid?: string; resume?: boolean }): Promise<string> {
      if (a.resume) {
        if (!a.pid) throw new Error('resume needs the pipeline id (pid)');
        return (await resumeInner(get(a.pid))).join('\n');
      }
      if (!a.spec) throw new Error('pipeline_start needs spec (a name from pipeline_list, or the absolute path of a .yaml file) or resume with pid');
      const loaded = load(a.spec), { file, hash, spec } = loaded;
      const specName = basename(file, '.yaml');
      if (!globalEnabledOf(specName)) throw Object.assign(new Error(`${specName} is disabled everywhere`), { status: 409 });
      checkSources(spec); checkChecks(spec); checkScripts(spec);
      let pid = spec.pipeline;
      for (let n = 2; states.has(pid); n++) pid = `${spec.pipeline}-${n}`;
      const taken = d.prepare?.(pid, spec.base) || undefined; // before the start is logged: no base branch, no pipeline
      commit([{ type: 'pipeline_started', pid, name: spec.pipeline, spec, specVersion: spec.version, specHash: hash, file, at: now() }]);
      const warn = (d.elsewhere?.(spec.pipeline) ?? []).map((w) => `warning: workspace ${JSON.stringify(w)} already works on a pipeline named ${JSON.stringify(spec.pipeline)} with the same notes folder; both may use the same spec and branch names`);
      if (taken) warn.unshift(taken);
      warn.push(...versionWarn(loaded.spec, loaded.text));
      const notes = await settle(pid);
      announce(get(pid), 'running', [...(taken ? [taken] : []), ...notes.filter((l) => l.startsWith('ESCALATE:'))]);
      return [`started ${pid}`, ...warn, ...notes, renderStatus(get(pid)).split('\n')[0]].join('\n');
  }

  async function advanceRaw(a: { pipeline: string; item: string; new_item?: Item; position?: number | 'front' | 'end'; exhausted?: boolean; verdict?: Verdict; report?: string; ref?: string; signature?: string; agent?: string; exit?: number; log?: string; retry?: boolean; resolve?: 'retry' | 'skip' | 'done' | `step:${string}`; note?: string; collect?: boolean; rerun?: boolean; ref_reuse?: boolean }, inner = false /* settle's own call for a waiting rerun: no announce, no nested settle, no closing lines */): Promise<string> {
      if (a.item === SOURCE) return await advanceSource(a);
      if (a.item === ADD) return await advanceAdd(a);
      const st = get(a.pipeline), it = itemOf(st, a.item), prev = it?.agent, was = st.status;
      if (a.collect === false && a.resolve !== 'done') throw new Error('collect: false only goes with resolve done');
      const u = a.resolve === 'skip' && !a.retry ? unqueue(st, a.item, now(), a.note) : undefined; // an item that waits and never started: no move, no agent to stop
      if (u) {
        if (!u.ok) throw new Error(u.error);
        commit(u.events);
        const settled = st.status === 'running' ? await settle(st.pid) : [], head = settled.filter((l) => l.startsWith('ESCALATE:'));
        announce(st, was, head);
        return [u.text, ...settled, ...(st.status === 'done' ? [`pipeline ${st.pid} finished: ${st.counts.done} done, ${st.counts.skipped} skipped`] : []), ...(!head.length && st.status === 'running' ? [QUIET] : [])].join('\n');
      }
      if (a.agent && it && prev !== a.agent && !a.resolve && autoDone.has(`${st.pid}\0${a.item}\0${a.agent}`)) return `ok: ${a.item} was already advanced by the server (arbiter: false), now ${it.state === 'in_flight' ? `at step ${it.step}` : it.state}; nothing changed. ${QUIET}`;
      sweep();
      if (a.retry && it && queued(st, it) && (st.status === 'running' || st.status === 'paused')) { // an item in line has no agent to run again: hand the head one, or say why not
        if (a.verdict || a.resolve) throw new Error('retry runs the step again: pass no verdict'); // a queued item has no agent to run again; a verdict or resolve is another call
        if (a.agent) throw new Error(`item ${a.item} is queued at step ${it.step} and has no agent: call retry without agent`);
        const notes = await settle(st.pid), cur = itemOf(st, a.item)!;
        announce(st, was, notes.filter((l) => l.startsWith('ESCALATE:')));
        return [cur.agent ? `ok: ${a.item} got agent ${cur.agent}` : `${a.item} is queued at ${it.step}`, ...notes].join('\n');
      }
      // No free slot: the resolve waits at the head of the pending items. A resolve of an escalated item takes back the slot the item holds while escalated, so only the hard cap on running items (in flight at or above the pool, a pool lowered below them) refuses it; at the cap the escalation is answered (the item skips, releasing its slot) and the rerun waits like a skipped one.
      const full = it?.state === 'escalated' ? !poolRoom(st) : !slotFree(st);
      if (!inner && (it?.state === 'escalated' || it?.state === 'skipped' || (it?.state === 'done' && a.rerun)) && a.resolve && a.resolve !== 'skip' && a.resolve !== 'done' && !a.retry && st.status === 'running' && full) {
        if (it.state === 'escalated') {
          const answered = advance(st, { item: a.item, resolve: 'skip', note: a.note }, now());
          if (!answered.ok) throw new Error(answered.error);
          commit(answered.events);
        }
        const q = queueRerun(st, a.item, a.resolve, now(), { ref: a.ref, refReuse: a.ref_reuse });
        if (!q.ok) throw new Error(q.error);
        commit(q.events);
        return `ok: ${a.item} is ${it.state} and the pool is full (${st.counts.inFlight} of ${st.spec.pool}): it is rerun (${a.resolve}) before the queued items as soon as a slot is free${a.resolve === 'retry' && isSerial(st, it.step) ? ', at the head of the line of step ' + it.step : ''}`;
      }
      const move = { reusable: (step: string) => !!it && reusable(st, step, a.item), item: a.item, verdict: a.verdict, report: a.report, ref: a.ref, signature: a.signature, agent: a.agent, exit: a.exit, log: a.log, retry: a.retry, resolve: a.resolve, note: a.note, rerun: a.rerun, refReuse: a.ref_reuse, costUsd: !a.resolve && prev ? unbooked(st, prev, d.costOf(prev)) : undefined };
      // The external run of an item that leaves by a resolve (escalated at a watch step, or skipped or done after one) may still run: only a hint, nothing is cancelled.
      const wstep = it && a.resolve && it.ref ? (it.state === 'escalated' ? it.step : it.history.at(-1)?.verdict === 'resolve' ? it.history.at(-1)?.step : undefined) : undefined, wsrc = wstep ? st.spec.steps[wstep] : undefined;
      let cancelHint = it?.ref && wsrc?.kind === 'watch' && wsrc.status_source && d.canCancel?.(wsrc.status_source) ? `external run ${it.ref} may still run: cancel_runner with source ${JSON.stringify(wsrc.status_source)} and the runnerId of item ${JSON.stringify(it.ref)} from runners_status` : '';
      let r = advance(st, move, now());
      // An item that would reach done is collected first: a conflict leaves the integration branch as it was and the item escalates instead; a resolve done is refused and the item stays as it was. collect: false (resolve done only) is for an item whose result is not in git.
      let collectNote: string | undefined;
      if (r.ok && r.to === 'done' && it && d.collect && a.collect !== false) {
        const c = await d.collect(st.pid, it.branch, st.spec.base);
        if (!c.ok && a.resolve === 'done') throw new Error(`could not collect the commits of item ${a.item} from ${it.branch}, so it stays ${it.state}: ${c.error}. Fix the branch and try again, or pass collect: false when its result is not in git`);
        if (!c.ok) r = advance(st, { ...move, holdDone: c.error }, now()); else collectNote = c.note;
      }
      if (!r.ok) throw new Error(it?.state === 'in_flight' && !a.resolve && !queued(st, it) ? `${r.error}. Allowed at step ${it.step}: ${allowedMoves(st, it.step)}` : r.error);
      const ev = r.events[0] as Extract<PipelineEvent, { type: 'pipeline_moved' }>;
      if (it && Object.hasOwn(st.spec.steps, r.to)) { // the next step agent starts before the move is logged: a failed spawn pauses and the move is not logged
        const step = st.spec.steps[r.to];
        if (step.kind === 'watch') { ev.ref = bind(st, it, r.to, a.ref, ev.rerun); if (ev.ref === it.ref && step.status_source === wsrc?.status_source) cancelHint = ''; } // the same run watched again is not left // a watch step starts no agent: its external id is watched instead
        else if (step.kind === 'script') try { // a script step runs its command instead of starting an agent: a resolve or retry that enters it runs it too
          const next = r.events.reduce((s, e) => apply(s, e), structuredClone(st));
          await startScript(st, it.item, it.branch, r.to, itemOf(next, a.item));
        } catch (e) {
          if (inner) { const note = `Paused after a failed start: could not start the rerun of item ${a.item} at step ${r.to}: ${(e as Error).message}; resume the pipeline and the rerun starts again`; commit([{ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note, at: now() }]); return `ESCALATE: ${note}`; }
          return pauseOnSpawn(st, was, `could not start step ${r.to} for item ${a.item}: ${(e as Error).message}; item ${a.item} stays at step ${it.step}`, a);
        }
        else if (!(step.agent?.serial && (a.resolve || r.to !== it.step))) try { // entering a serial step queues the item: dispatch gives it an agent
          const next = r.events.reduce((s, e) => apply(s, e), structuredClone(st));
          const sp = task(next, it.item, it.branch, r.to, itemOf(next, a.item));
          if (a.retry || a.resolve || r.to === it.step) { const id = await d.spawn(sp); spawnedAs.set(id, sp.role); ev.agent = id; } else ev.agent = await begin(st, a.item, sp, r.to, it.agent ? 1 : 0); // a retry, a resolved escalation and a step that runs again after it failed start a fresh agent
        } catch (e) {
          if (inner) { const note = `Paused after a failed start: could not start the rerun of item ${a.item} at step ${r.to}: ${(e as Error).message}; resume the pipeline and the rerun starts again`; commit([{ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note, at: now() }]); return `ESCALATE: ${note}`; }
          return pauseOnSpawn(st, was, `could not start step ${r.to} for item ${a.item}: ${(e as Error).message}; item ${a.item} stays at step ${it.step}`, a);
        }
      }
      // The agent that ended its step waits in the step's pool for the next item, unless the step ended in a retry or an escalation, its item's worktree goes, the same step runs again (this agent just failed it) or a limit rotates it out.
      let rotated: string | undefined, gone: 'rotated' | 'reload' = 'rotated';
      if (prev && it && !a.retry && !a.resolve && reuseOf(st.spec.steps[it.step])) {
        const i = d.agentInfo?.(prev), ends = (r.to === 'done' || r.to === 'skip') && st.spec.steps[it.step].workdir === 'item';
        const cur = st.spec.steps[it.step]; // a reload may have changed what the step asks of its agent: such an agent is not parked
        if (i?.idle && !ends && r.to !== it.step && r.to !== 'escalate') { if (!matches(prev, i, { ...cur.agent, stepPrompt: cur.system_prompt })) (rotated = 'the step changed', gone = 'reload'); else { rotated = parkLimit(st, it.step, prev, i); if (!rotated) ev.parked = true; } }
      }
      commit(r.events);
      if (prev && rotated) commit([{ type: 'pipeline_agent_released', pid: st.pid, agent: prev, reason: gone, at: now() }]);
      if (prev && !ev.parked) stopQuiet(prev);
      if (it && (r.to === 'done' || r.to === 'skip')) releaseItem(st, a.item);
      const kept = it && (r.to === 'done' || r.to === 'skip') ? await d.finish?.(st.pid, it.branch) : undefined;
      const line = a.resolve && isSerial(st, r.to); // a resolve into a serial step: the line is built once dispatch has run
      const userEsc = r.to === 'escalate' && (it?.escTo ?? st.spec.escalate.to) === 'user'; // the item escalation is answered in the panel, not by the arbiter: the line never reaches the arbiter, the chat notice still reaches the user. The route may come from an escalate.rules match (escTo), not just escalate.to
      const esc = userEsc ? r.escalations.slice(1) : r.escalations; // caps, same_failure and budget lines follow the item line and always reach the arbiter
      const out = [line ? '' : a.retry ? `ok: ${a.item} step ${ev.from} runs again, agent ${ev.agent}` : `ok: ${a.item} ${ev.from} -> ${r.to}${ev.agent ? `, agent ${ev.agent}` : ''}`, ...(r.healed ? [`auto-healed: signature ${JSON.stringify(r.healed.sig)} matched an escalate.rules step target, the item reruns ${r.to} (auto-heal ${r.healed.n}); nothing to answer`] : []), ...(collectNote ? [collectNote] : []), ...(kept ? [kept] : []), ...(cancelHint ? [cancelHint] : []), ...esc, ...r.notices, ...(userEsc ? [`ok: ${a.item} escalated; this escalation is routed to the user, who answers in the panel`] : [])];
      const settled = !inner && (st.status === 'paused' || st.status === 'running') ? await settle(st.pid) : [];
      if (line && inner) out[0] = `ok: ${a.item} ${ev.from} -> ${r.to}, in line`; // dispatch has not run yet: the closing dispatch of settle gives the head of the line its agent
      else if (line) {
        const agent = itemOf(st, a.item)?.agent;
        out[0] = agent ? `ok: ${a.item} ${ev.from} -> ${r.to}, agent ${agent}` : `${a.item} is queued at ${r.to}${queueOf(st, r.to)[0]?.item.id === a.item ? ' (head of the queue)' : ''}${st.status === 'paused' ? '; it gets an agent on resume' : ''}`;
      }
      if (inner) return out.filter(Boolean).join('\n');
      out.push(...settled);
      if (st.status === 'done') out.push(`pipeline ${st.pid} finished: ${st.counts.done} done, ${st.counts.skipped} skipped`);
      const loud = [...esc, ...settled.filter((l) => l.startsWith('ESCALATE:')), ...r.notices]; // what the arbiter must react to
      const head = [...r.escalations, ...settled.filter((l) => l.startsWith('ESCALATE:')), ...r.notices]; // the chat notice also carries a user-routed escalation to the user
      if (!loud.length && st.status === 'running') out.push(QUIET);
      announce(st, was, head);
      return out.join('\n');
  }


  async function autoAdvanceRaw(agentId: string, r: { text: string }): Promise<boolean | { note: string }> {
      for (const st of states.values()) {
        if (st.status !== 'running') continue;
        const it = Object.values(st.items).find((i) => i.state === 'in_flight' && i.agent === agentId);
        if (!it || queued(st, it)) continue;
        const from = it.step;
        if (arbiterOf(st.spec, from)) return false; // the arbiter routes this step: the report is arbiter work
        const step = st.spec.steps[from], to = step.on.verified;
        if (step.kind !== 'agent' || !to || to === from) return false; // no target or the same step again: the arbiter judges
        if (reportLines(r.text, 'SIGNATURE').some((s) => sigOf(s))) return false; // a verified report that names a failure class is not unambiguous
        const one = (k: string) => { const v = reportLines(r.text, k).at(-1); return v && !/\s/.test(v) ? v : undefined; };
        const prev = it.agent, costUsd = prev ? unbooked(st, prev, d.costOf(prev)) : undefined; // as advance() books it: a budget crossing shows in the dry run
        const move = { item: it.item.id, verdict: 'verified' as const, report: one('REPORT'), ref: one('REF'), agent: agentId };
        const dry = advance(st, { ...move, costUsd, reusable: (s: string) => reusable(st, s, it.item.id) }, now());
        if (!dry.ok || dry.to !== to || dry.events.length !== 1 || dry.escalations.length || dry.notices.length) return false;
        let out = '', threw: string | undefined;
        try { out = await advanceRaw({ pipeline: st.pid, ...move }); } catch (e) { threw = (e as Error).message; }
        const cur = itemOf(st, it.item.id);
        const moved = !!cur && (cur.agent !== agentId || cur.step !== from || cur.state !== 'in_flight'); // a throw after the move was logged leaves the item moved
        if (threw ? !moved : !out.startsWith('ok:')) return false; // not moved: a failed spawn paused the pipeline and the item kept its agent, so the report keeps its [pipeline] line
        commit([{ type: 'pipeline_advanced', pid: st.pid, item: it.item.id, step: from, to, agent: agentId, source: 'auto', at: now() }]);
        const note = threw ? `pipeline_advance failed after the move: ${threw}; call pipeline_status` : out.replace(QUIET, '').trim();
        return !threw && !/ESCALATE:|budget:/.test(out) ? true : { note };
      }
      return false;
  }


  async function restartNotesRaw(interrupted: (agentId: string) => boolean, external?: (source: string, ref: string) => string | undefined): Promise<string[]> {
      const out: string[] = [];
      for (const st of states.values()) {
        if (st.status === 'done' || st.status === 'stopped') continue;
        if (st.intake && interrupted(st.intake)) out.push(`[pipeline ${st.pid}] source: intake agent ${st.intake} interrupted by a restart; call pipeline_advance(${JSON.stringify(st.pid)},"${SOURCE}", verdict: "partial", agent: ${JSON.stringify(st.intake)}) to fetch again.`);
        for (const { item, step } of dispatchPlan(st)) out.push(`[pipeline ${st.pid}] step ${step}: ${Object.values(st.items).filter((i) => i.step === step && queued(st, i)).length} items queued and no agent working; call pipeline_advance(pipeline: ${JSON.stringify(st.pid)}, item: ${JSON.stringify(item)}, retry: true).`);
        for (const it of Object.values(st.items)) if (waiting(st, it) && it.ref) { // a final status that came while nobody was told (a restart in between) would wait forever
          const source = st.spec.steps[it.step].status_source!, status = external?.(source, it.ref);
          if (status && externalVerdict(status)) { // externalLine applies an arbiter: false auto-move itself: only a line for the arbiter becomes a note, a quiet verdict none
            const r = await externalLineRaw({ source, id: it.ref, to: status });
            if (typeof r === 'object') out.push(r.line);
          }
        } else if (it.state === 'in_flight' && it.agent && interrupted(it.agent)) out.push(`[pipeline ${st.pid}] ${JSON.stringify(it.item.id)} step ${it.step}: agent ${it.agent} interrupted by a restart; call pipeline_advance(${JSON.stringify(st.pid)},${JSON.stringify(it.item.id)}, retry: true, agent: ${JSON.stringify(it.agent)}).`);
        else if (it.state === 'in_flight' && st.spec.steps[it.step]?.kind === 'script') out.push(`[pipeline ${st.pid}] ${JSON.stringify(it.item.id)} step ${it.step}: the command was interrupted by a restart and no answer will come from it; call pipeline_advance(${JSON.stringify(st.pid)},${JSON.stringify(it.item.id)}, verdict: "failed", signature: "script-error").`);
      }
      return out;
  }


  function pauseRaw(pid: string, reason?: string, by?: string): string {
      const st = get(pid);
      if (st.status !== 'running') throw Object.assign(new Error(`pipeline ${pid} is ${st.status}, not running`), { status: 409 });
      const note = reason?.startsWith('Paused') ? reason : by ? `Paused by ${by}${reason ? `: ${reason}` : ''}` : reason ? `Paused by you: ${reason}` : 'Paused by you';
      commit([{ type: 'pipeline_stopped', pid, reason: 'paused', note, at: now() }]);
      return `paused ${pid}`;
  }

  async function resumeApi(pid: string): Promise<{ status: PipelineState['status']; note?: string }> {
      const st = get(pid);
      await resumeInner(st);
      return { status: st.status, ...(st.status === 'paused' && st.pauseNote && { note: st.pauseNote }) };
  }

  async function setPoolRaw(pid: string, n: unknown): Promise<{ pool: number }> {
      const st = get(pid);
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > maxPool()) throw Object.assign(new Error(`pool must be a whole number from 1 to ${maxPool()}`), { status: 400 });
      if (st.status === 'done' || st.status === 'stopped') throw Object.assign(new Error(`pipeline ${pid} is ${st.status}`), { status: 409 });
      if (n === st.spec.pool) return { pool: n };
      if (n > st.spec.pool && d.checks) for (const [name, c] of Object.entries(st.spec.checks ?? {})) { // more items at once need more ids of the status source
        try { d.checks.check(c.source, { ids: n * Object.values(st.spec.checks ?? {}).filter((o) => o.source === c.source).length }); }
        catch (e) { throw Object.assign(new Error(`check "${name}" reads status source "${c.source}", which cannot take a pool of ${n}: ${(e as Error).message}`), { status: 409 }); }
      }
      const was = st.status;
      commit([{ type: 'pipeline_pool', pid, pool: n, at: now() }]);
      if (was === 'running') announce(st, was, (await settle(pid)).filter((l) => l.startsWith('ESCALATE:')));
      return { pool: n };
  }

  function setPoolAutoRaw(pid: string): { autoscale: 'active' } {
      const st = get(pid);
      if (!st.spec.pool_autoscale) throw Object.assign(new Error(`pipeline ${pid} has no pool_autoscale section: the pool is manual`), { status: 409 });
      if (st.status === 'done' || st.status === 'stopped') throw Object.assign(new Error(`pipeline ${pid} is ${st.status}`), { status: 409 });
      if (st.autoscale !== 'suspended') return { autoscale: 'active' };
      commit([{ type: 'pipeline_autoscale', pid, on: true, at: now() }]);
      return { autoscale: 'active' };
  }

  // POST /api/pipelines/<pid>/manage: the autoscale override fields of the spec this pipeline runs (every, min, max, onShrink, onGrow, metrics; tickEvery is the alias of every), written to the workspace layer, never the spec file. {revert: true} clears the whole entry. A changed every reschedules the next tick at once; any other write leaves the timer where it is. Returns the stored entry (undefined after a revert).
  function manageRaw(pid: string, b: Record<string, unknown>): { overrides: PipelineOverride | undefined } {
    const st = get(pid);
    if (st.status === 'done' || st.status === 'stopped') throw Object.assign(new Error(`pipeline ${pid} is ${st.status}`), { status: 409 });
    const name = specNameOf(st), file = overrideFile(), wasEvery = effectiveOf(st).every;
    if (b.revert !== undefined) {
      if (b.revert !== true) throw new Error(`revert must be true (clears the workspace entry of ${name} in one go), not ${JSON.stringify(b.revert)}`);
      if (Object.keys(b).some((k) => k !== 'revert' && k !== 'ws')) throw new Error('revert goes alone: no override field may ride with it');
      revertOverride(file, name);
    } else writeOverride(file, name, parseOverridePatch(b), st.spec.pool_autoscale); // the validation names the bound and throws before anything is stored, also when a single-sided min or max crosses the spec's other side
    if (effectiveOf(st).every !== wasEvery && autoTimers.has(pid)) { autoTimers.get(pid)!(); autoTimers.delete(pid); syncAutoscale(); } // only a changed every moves the next tick, not just the one after
    return { overrides: readOverrides(file)[name] };
  }

  async function nextRaw(pid: string): Promise<string> {
      const st = get(pid), head = st.queue[0];
      if (!head) throw Object.assign(new Error(`the queue of pipeline ${st.pid} is empty: nothing waits to start`), { status: 409 });
      const r = addItem(st, head, now(), taken, { whilePaused: true });
      if (!r.ok) throw Object.assign(new Error(r.error), { status: 409 });
      const ev = r.events[0] as Extract<PipelineEvent, { type: 'pipeline_item_added' }>;
      const start = st.spec.steps[st.spec.start];
      if (start?.kind === 'script') {
        try { await startScript(st, ev.item, ev.branch, st.spec.start); } // the command starts before the item is logged: a failed start changes nothing
        catch (e) { throw Object.assign(new Error(`could not start item ${ev.item.id}: ${(e as Error).message}`), { status: 409 }); }
      } else if (!isSerial(st, st.spec.start)) {
        const hit = capHit(st, reusable(st, st.spec.start, ev.item.id) ? 0 : 1); // the same check dispatch makes: a budget or spawn-cap pause answers before a new agent starts, a parked agent that fits needs no room
        if (hit) throw Object.assign(new Error(hit), { status: 409 });
        try { ev.agent = await begin(st, ev.item.id, task(st, ev.item, ev.branch, st.spec.start), st.spec.start); } // the agent starts before the item is logged: a failed spawn changes nothing
        catch (e) { throw Object.assign(new Error(`could not start item ${ev.item.id}: ${(e as Error).message}`), { status: 409 }); }
      }
      const was = st.status;
      commit(r.events);
      const notes: string[] = [];
      if (st.status === 'running') await dispatch(st, notes); // a serial start step: its head gets an agent; a paused pipeline holds the line
      announce(st, was, notes.filter((l) => l.startsWith('ESCALATE:')));
      // No agent only at a serial start step: a paused pipeline holds the line until resume, a running one only until the step frees up (the item ahead finishes or its escalation is resolved). A script start step says the command works, not an agent.
      const got = itemOf(st, ev.item.id)?.agent;
      const wait = st.status === 'paused' ? ' (in line; it gets an agent on resume)' : ' (in line; it gets an agent when the line moves)';
      return `ok: item ${ev.item.id} of pipeline ${pid} started${got ? `, agent ${got}` : start?.kind === 'script' ? ', the command runs' : wait}`;
  }

  function stopRaw(pid: string, pause?: boolean): string {
      const st = get(pid);
      if (st.status === 'done' || st.status === 'stopped') throw new Error(`pipeline ${pid} is already ${st.status}`);
      commit([{ type: 'pipeline_stopped', pid, reason: pause ? 'paused' : 'user', costUsd: pause ? undefined : liveCost(st), at: now() }]);
      if (!pause) { for (const it of Object.values(st.items)) if (it.state === 'in_flight' && it.agent) stopQuiet(it.agent); if (st.intake) stopQuiet(st.intake); for (const [k, h] of handles) if (k.startsWith(`${pid}\0`)) h.kill(); releaseAll(st, 'ended'); } // a pause lets a running command finish; a stop kills it (its completion then moves nothing: the pipeline is stopped)
      return `${pause ? 'paused' : 'stopped'} ${pid}`;
  }

  // The collector dependents join, shared by the api methods: for each metric collector, the names of this
  // workspace's pipelines whose pool_autoscale.metrics name it (catalog specs parsed once, plus running pipelines).
  function usingCollectors(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const add = (m: unknown, pipeline: string) => {
      const n = metricEntryName(m);
      if (!n) return;
      const l = out.get(n) ?? [];
      if (!l.includes(pipeline)) l.push(pipeline);
      out.set(n, l);
    };
    const data = d.data();
    for (const s of listSpecs(data).specs) {
      if (s.error) continue;
      try { for (const m of resolveSpec(s.name, data).spec.pool_autoscale?.metrics ?? []) add(m, s.name); } catch { /* an invalid spec is listed with its own error; its collectors stay unknown */ }
    }
    for (const st of states.values()) if (st.status === 'running' || st.status === 'paused') for (const m of st.spec.pool_autoscale?.metrics ?? []) add(m, st.spec.pipeline);
    return out;
  }

  const api = {
    // Rebuilds state from one logged event (restore()).
    restore: fold,

    start: (a: { spec?: string; pid?: string; resume?: boolean }) => chained(() => startRaw(a)),

    // The catalog of this workspace's data folder: what each spec is, whether it is valid, and where it runs here. Starts nothing.
    list(): string {
      const data = d.data();
      const { specs, more } = listSpecs(data), run = [...states.values()].filter((st) => st.status === 'running' || st.status === 'paused');
      if (!specs.length) return `no specs in ${data}/pipelines`;
      return [...specs.map((s) => {
        if (s.error) return `${s.name}: invalid: ${s.error}`;
        const here = run.filter((st) => st.file === s.file).map((st) => st.pid);
        return `${s.name}: valid, ${s.steps} steps, source ${s.source}, goal ${s.goal}, pool ${s.pool}${s.outdated ? `, outdated (spec version ${s.version}, current ${formats().spec.current})` : ''}${here.length ? `, running here: ${here.join(', ')}` : ''}${s.description ? ` | ${s.description}` : ''}`;
      }), ...(more ? [`${more} more files not listed`] : [])].join('\n');
    },

    // The per-workspace pipeline count for the tab summary poll: every pipeline this workspace has, any status, so the Pipeline notices row of the VIEW menu stays while its chat lines are in the log. Cheap on purpose, never the overview.
    count(): number { return states.size; },

    // GET /api/pipelines: the same catalog as list() as data (plus the global enabled flag of each spec), and the running pipelines of this workspace with their escalated items and pool limits. Each pipeline also carries its autoscale defaults (the spec section) and the workspace override entry, so the dialog can diff them without a second fetch; `autoscale` holds the effective min and max.
    overview(): { specs: (SpecInfo & { globalEnabled: boolean })[]; more?: number; pipelines: { pid: string; name: string; paused: boolean; pauseReason?: string; pool: number; poolMax: number; autoscale: { min: number; max: number } | null; defaults?: EffectiveAutoscale; overrides?: PipelineOverride; escalateTo: Spec['escalate']['to']; counts: PipelineState['counts']; escalated: { item: string; step: string; question?: string; to?: Spec['escalate']['to'] }[] }[] } {
      const { specs, more } = listSpecs(d.data());
      const pipelines = [...states.values()].filter((st) => st.status === 'running' || st.status === 'paused').map((st) => {
        const eff = st.spec.pool_autoscale ? effectiveOf(st) : undefined;
        return {
          pid: st.pid, name: st.spec.pipeline, paused: st.status === 'paused', ...(st.pauseNote && { pauseReason: st.pauseNote }), escalateTo: st.spec.escalate.to,
          pool: st.spec.pool, poolMax: maxPool(), autoscale: eff ? { min: eff.min, max: eff.max } : null, ...(eff && { defaults: effectiveAutoscale(st.spec.pool_autoscale) }), ...(eff && entryOf(st) && { overrides: entryOf(st) }), counts: st.counts,
          escalated: Object.values(st.items).filter((i) => i.state === 'escalated').map((i) => ({ item: i.item.id, step: i.step, ...(i.reason && { question: i.reason }), ...(i.escTo && { to: i.escTo }) })),
        };
      });
      return { specs: specs.map((s) => ({ ...s, globalEnabled: globalEnabledOf(s.name) })), ...(more && { more }), pipelines };
    },

    // Whether a spec of this name sits in this workspace's catalog (the settings route checks it).
    hasSpec(name: string): boolean {
      return listSpecs(d.data()).specs.some((s) => s.name === name);
    },

    // The escalation route of one pipeline ('arbiter', 'user' or 'both'), or of one escalated item when `item` names one (an escalate.rules match may route it elsewhere): for the resolve endpoint. undefined when no such pipeline exists.
    escalateTo: (pid: string, item?: string): Spec['escalate']['to'] | undefined => {
      const st = states.get(pid);
      if (!st) return undefined;
      const it = item === undefined ? undefined : itemOf(st, item);
      return it?.state === 'escalated' && it.escTo ? it.escTo : st.spec.escalate.to;
    },

    advance: (a: Parameters<typeof advanceRaw>[0], inner = false) => chained(() => advanceRaw(a, inner)),

    // arbiter: false: a clean verified report of an agent step moves its item through advance(), exactly as the arbiter's call would, and the arbiter is not woken (a target done or skip ends the item quietly; the announce of a finished pipeline is a chat line, no arbiter turn). The caller has checked autoEligible. Returns false when nothing changed (anything unclear, or a move that would escalate, pause or hit a cap: the arbiter gets the report as usual), true when the item moved quietly, and { note } when it moved but the arbiter must hear what the move caused (an escalation or pause of another item, a budget line): the caller puts the note into the report, whose own [pipeline] line is empty because the agent is no longer bound.
    autoAdvance: (agentId: string, r: { text: string }) => chained(() => autoAdvanceRaw(agentId, r)),

    // The server line that tells the arbiter a report is pipeline work: for an agent bound to an item in flight, the exact call to make. Built from state, never from report text. '' for any other agent.
    annotation(agentId: string, agentStatus?: string): string {
      for (const st of states.values()) {
        if (st.status === 'done' || st.status === 'stopped') continue;
        if (st.intake === agentId) {
          const ended = agentStatus === 'error' || agentStatus === 'stopped' ? ` The agent ended with status ${agentStatus}: use verdict failed.` : '';
          return `\n[pipeline ${st.pid}] source: the intake agent reported: route with pipeline_advance(${JSON.stringify(st.pid)},"${SOURCE}",verdict, new_item: {id, title, link?, payload?, ticket?} or exhausted: true, agent: ${JSON.stringify(agentId)}). verified with new_item adds the item; verified with exhausted: true says no items are left; partial means nothing usable, fetch again; failed pauses the pipeline.${ended}`;
        }
        const it = Object.values(st.items).find((i) => i.state === 'in_flight' && i.agent === agentId);
        if (!it) continue;
        const n = it.attempts[it.step] ?? 1, max = st.spec.steps[it.step]?.max_attempts ?? 2;
        const ended = agentStatus === 'error' || agentStatus === 'stopped' ? ` The agent ended with status ${agentStatus}: use verdict failed.` : '';
        return `\n[pipeline ${st.pid}] ${JSON.stringify(it.item.id)} step ${it.step} attempt ${n}/${max}: route with pipeline_advance(${JSON.stringify(st.pid)},${JSON.stringify(it.item.id)},verdict, report?, ref?, signature?, agent: ${JSON.stringify(agentId)}).${ended}`;
      }
      return '';
    },

    // One note per item in flight whose step agent was cut off by a server restart (`interrupted` tells which agents). No report will come from such an agent: the arbiter restarts the step with retry.
    restartNotes: (interrupted: (agentId: string) => boolean, external?: (source: string, ref: string) => string | undefined) => chained(() => restartNotesRaw(interrupted, external)),

    tick,
    syncWatches, // after a restore, before the check rows
    syncChecks, // after a restore, once the check rows can be added
    syncAutoscale, // after a restore: start the autoscale timers of the running pipelines

    // True for an agent that waits in a pool: it belongs to the server, and send_to_agent refuses it.
    parked: (id: string) => [...states.values()].some((st) => Object.values(st.parked).some((l) => l.includes(id))),
    // True for an agent that was parked or works a later item at a step with reuse: the reuse limits bound its context and spend, so the generic alerts stay quiet. Not for an agent on its first item.
    managed: (id: string) => [...states.values()].some((st) => Object.values(st.parked).some((l) => l.includes(id)) || (servedBy(st, id).length > 1 && Object.values(st.items).some((i) => i.state === 'in_flight' && i.agent === id && reuseOf(st.spec.steps[i.step])))),
    sweep: () => chained(async () => { sweep(); }),

    externalLine: (c: { source: string; id: string; to: string }) => chained(() => externalLineRaw(c)),
    // True while an item waits on this external id: its final status reaches the arbiter whatever the status source's notify setting says.
    watching: (source: string, ref: string) => [...states.values()].some((st) => st.status !== 'done' && st.status !== 'stopped' && Object.values(st.items).some((i) => waiting(st, i) && i.ref === ref && st.spec.steps[i.step].status_source === source)),

    // Names of the specs of pipelines that still work, for another workspace's same-spec warning.
    activeNames: () => [...states.values()].filter((st) => st.status === 'running' || st.status === 'paused').map((st) => st.spec.pipeline),

    // The collector dependents join and its one-collector lookup: which pipelines tick on which collector (see usingCollectors above).
    usingCollectors,
    // The pipeline names that tick on one collector, [] when none does.
    usingCollector: (name: string): string[] => usingCollectors().get(name) ?? [],

    // True when an item of this branch is done or skipped: its worktree was freed on purpose and a restore must not add it back.
    itemEnded: (branch: string) => [...states.values()].some((st) => Object.values(st.items).some((i) => i.branch === branch && (i.state === 'done' || i.state === 'skipped'))),

    seedLines: () => [...states.values()].map(seedLine).filter(Boolean),

    // One panel per pipeline (see panelViews). The live row lookup joins the pipeline's own polled rows into the payload.
    views: (interrupted?: (agentId: string) => boolean) => panelViews(states.values(), interrupted, d.runRow && d.checkRow ? { run: d.runRow, check: d.checkRow } : undefined),

    status(pid?: string): string {
      const line = (st: PipelineState) => renderStatus(st) + drift(st) + autoNote(st);
      if (pid) return line(get(pid));
      return states.size ? [...states.values()].map(line).join('\n\n') : 'no pipelines in this workspace';
    },

    // The panel's controls: the same moves as pipeline_stop {pause} and pipeline_start {resume}, plus the pool size. Errors carry the HTTP status. Every pause note names who paused: the panel (no `by`) records "Paused by you", an agent tool passes its id as `by`; a reason that already starts with "Paused" is taken as the whole note.
    pause: (pid: string, reason?: string, by?: string) => chained(async () => pauseRaw(pid, reason, by)),
    resume: (pid: string) => chained(() => resumeApi(pid)),
    // Sets the pool size as an override of the spec file. Running agents are never stopped: a smaller pool only starts nothing new until the items in flight fall below it. A bigger pool starts items at once. A manual set suspends the autoscale of a spec with a pool_autoscale section (apply marks it) until setPoolAuto hands control back.
    setPool: (pid: string, n: unknown) => chained(() => setPoolRaw(pid, n)),

    // The panel's Auto hand-back button: hands the pool to autoscale again after a manual set suspended it. Refused for a spec without a pool_autoscale section and a pipeline that ended; mid-run is fine, the next tick applies.
    setPoolAuto: (pid: string) => chained(async () => setPoolAutoRaw(pid)),

    // The manage route behind the Pipelines dialog: the autoscale override fields of the spec this pipeline runs, written to the workspace layer (pipeline-overrides.json), never the spec file. {revert: true} clears the entry.
    manage: (pid: string, b: Record<string, unknown>) => chained(async () => manageRaw(pid, b)),

    // The panel's "Add next from queue": force-starts the head of the queue, also while paused (the first step agent starts; a serial start step holds its line until a resume dispatches it). Refusals are 409 (an empty queue, no pool or goal room, a budget or cap pause: the same capHit message the arbiter-driven paths pause with); an unknown pid carries no status.
    next: (pid: string) => chained(() => nextRaw(pid)),

    stop: (pid: string, pause?: boolean) => chained(async () => stopRaw(pid, pause)),
  };
  return api;
}
