// Pipelines: items go through a graph of steps without the user. Pure core, no SDK, no I/O: spec parse and validation, the reducer over the pipeline events, the legal moves and their escalation rules, the pool refill and the status table text. The server (T2 and later) persists the events this file returns and runs the effects.
import { isMap, isSeq, LineCounter, parseDocument } from 'yaml';
import { z } from 'zod';
import { FormatVersionError, formats, readVersion } from '../formats.ts';
import { getPipelinesConfig } from './pipelines-config.ts';
import type { EffectiveAutoscale } from './pipeline-overrides.ts';

// Largest pool a spec or the panel may set: limits.maxPool of pipelines.json (loaded once at server start; a test sets its own with setPipelinesConfig).
export const maxPool = () => getPipelinesConfig().limits.maxPool;
// Largest item list a list source may hold: limits.maxItems of the same config.
export const maxItems = () => getPipelinesConfig().limits.maxItems;
// The default of limits.maxItems, used when the config leaves it out; pipelines-config.schema.json carries the same number as its default.
export const MAX_ITEMS = 500;
export const MAX_PREV_REFS = 10, MAX_STEPS = 30, MAX_PROMPT = 8000, MAX_HISTORY = 20, MAX_ROWS = 25, FINISHED_ROWS = 5, MAX_ESCALATE_RULES = 20;
const TERMINALS = ['done', 'skip', 'escalate'] as const;
const DEFAULT_MAX_ATTEMPTS = 2;
// The `to: step:<name>` form of an escalate.rules entry: the shape of a step name; parse() checks the step exists and is not a watch step.
const STEP_RULE_TO = /^step:[a-z0-9][a-z0-9_-]{0,39}$/;

// ---- Schema ----
const name = z.string().regex(/^[a-z0-9-]{1,40}$/, 'must match [a-z0-9-], 1 to 40 chars');
const stepName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'must match [a-z0-9][a-z0-9_-], 1 to 40 chars').refine((s) => !(TERMINALS as readonly string[]).includes(s), 'is a reserved target');
export const itemSchema = z.strictObject({ id: z.string().min(1).max(200), title: z.string().min(1).max(200), link: z.string().max(2000).optional(), payload: z.string().max(4000).optional(), ticket: z.string().trim().min(1).max(200).optional() }); // an explicit ticket: it wins over every derived rule in the panel
// Paths and names from a spec reach prompts and git: plain characters only, no `..`.
const absPath = z.string().max(500).refine((p) => /^\/[A-Za-z0-9_.\/-]+$/.test(p) && !p.split('/').includes('..'), { error: (i) => `${JSON.stringify(i.input)} must be an absolute path of a-z A-Z 0-9 _ . / - without ..` });
const baseName = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.\/-]*$/, 'must be a branch name of a-z A-Z 0-9 _ . / -, not starting with - or .').refine((b) => !/\.\.|\/\/|\/\.|\.lock(\/|$)|[\/.]$/.test(b), 'is not a valid git branch name');
// A step agent and the intake agent name a squad role by id (a step names the squad role directly): the squad of
// the workspace resolves the id into connection, model and effort at spawn time, and an unknown role fails the
// spawn. `effort` is an optional per-step override of the role's effort, in the Jarvis vocabulary (low, medium,
// high); the connection's effort map translates it at session start.
export const Efforts = z.enum(['low', 'medium', 'high']);
export type Effort = z.output<typeof Efforts>;
const roleId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'must be a role id of a-z 0-9 -, at most 40 chars');
const agentSchema = z.strictObject({ name: z.string().min(1).max(60), role: roleId, effort: Efforts.optional() });
// `reuse` on a step agent: after its step the agent waits for the next item of the same step instead of stopping, until a limit is hit (items served, context tokens, optional spend).
export const REUSE_ITEMS = 5, REUSE_TOKENS = 80_000;
const reuseSchema = z.union([z.literal(true), z.strictObject({ items: z.number().int().min(1).max(100).optional(), tokens: z.number().int().min(1000).optional(), usd: z.number().min(0).optional() })]);
// `serial`: the step works its items one at a time, first in first out, with at most one agent; an item that escalates keeps its slot and its place at the head of the line, and the step goes on working the items behind it until the user resolves it.
const stepAgentSchema = agentSchema.extend({ reuse: reuseSchema.optional(), serial: z.boolean().optional() });
const target = z.string().min(1).max(40);
const stepSchema = z.strictObject({
  kind: z.enum(['agent', 'watch', 'script']).default('agent'),
  arbiter: z.boolean().optional(), // default: the pipeline's value (arbiterOf); a script step may only say false: it carries no report to judge
  agent: stepAgentSchema.optional(),
  prompt: z.string().max(MAX_PROMPT).optional(),
  system_prompt: z.string().max(MAX_PROMPT).optional(), // static text appended to the system prompt of the step agent; per-item data goes into `prompt`
  workdir: z.enum(['item', 'none']).default('item'),
  status_source: z.string().min(1).max(60).optional(),
  // The routing map. An agent or watch step routes the three verdicts; a script step also routes exit codes (0 to 255, as digit keys) and the fallback word `else`.
  // The keys are checked per kind in parse(), with line and column: a zod record cannot reject an unknown key per kind.
  on: z.record(z.string(), target).default({}),
  max_attempts: z.number().int().min(1).max(20).default(DEFAULT_MAX_ATTEMPTS),
  on_exhausted: target.default('escalate'),
  command: z.array(z.string().min(1).max(500), { error: (iss) => typeof iss.input === 'string' ? 'must be a list of argv words, like [node, check.js, {{item.id}}]: Jarvis runs no shell, so write one word per entry' : undefined }).min(1).max(100, { error: 'at most 100 words' }).optional(), // a script step's argv, one word per entry; a placeholder fills one whole word (never a shell)
  timeout_s: z.number().int().min(1).max(86_400).optional(), // a script step's own timeout; the default comes from defaults.scriptTimeoutS of the pipelines config
});
const sourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), items: z.array(itemSchema).optional(), file: absPath.optional() }),
  z.strictObject({ kind: z.literal('agent'), agent: agentSchema.optional(), prompt: z.string().min(1).max(MAX_PROMPT) }),
  z.strictObject({ kind: z.literal('counter'), title: z.string().min(1).max(200).optional() }),
]);
// `checks`: a periodic look at a status source for every item in some steps, shown as columns of the pipeline panel. The spec names an approved status source and the id it gets (a template), never a command line.
export const MAX_CHECKS = 5, MAX_CHECK_COLUMNS = 8, CHECK_FIELD = /^(state|detail|step|progress|costUsd|fields\.[a-z][a-z0-9_]{0,23})$/, CHECK_VARS = ['item.id', 'item.slug', 'pid', 'ref'];
const checkColumnSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/, 'must match [a-z][a-z0-9_], 1 to 24 chars'),
  label: z.string().min(1).max(24),
  field: z.string().regex(CHECK_FIELD, 'must be state, detail, step, progress, costUsd or fields.<key>'),
});
const checkSchema = z.strictObject({
  source: z.string().min(1).max(60),
  id: z.string().min(1).max(200),
  every: z.string().regex(/^\d{1,4}[sm]$|^1h$/, 'must be like 30s, 5m or 1h').optional(),
  steps: z.array(stepName).min(1).max(MAX_STEPS).optional(),
  columns: z.array(checkColumnSchema).min(1).max(MAX_CHECK_COLUMNS),
});
// Seconds of a check's `every` (15 to 3600), NaN when it is out of range.
export const everyS = (e: string) => { const n = parseInt(e, 10) * (e.endsWith('h') ? 3600 : e.endsWith('m') ? 60 : 1); return n >= 15 && n <= 3600 ? n : NaN; };
// The id a check gets for an item: `{{item.id}}`, `{{item.slug}}`, `{{pid}}` and `{{ref}}` (the external id the item carries) filled in; '' when the template needs a ref the item does not have yet. Not quoted: it is one argument, never a shell word.
export function checkId(template: string, v: { item: Item; pid: string; ref?: string }): string {
  if (!v.ref && template.includes('{{ref}}')) return ''; // the item has no external id yet
  const vars: Record<string, string> = { 'item.id': v.item.id, 'item.slug': itemSlug(v.item), pid: v.pid, ref: v.ref ?? '' };
  return template.replace(/\{\{([a-z_.]+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));
}
export type Check = z.output<typeof checkSchema>;
// `pool_autoscale`: scales the pool from metric collectors of the same workspace. Every metrics entry names a collector and the row (keyed by the row's id or label, whichever the collector's rows carry) whose grow, hold or shrink value decides; the collector's own verdict is never read. Worst verdict wins (bad > warn > ok): grow raises the pool by on_grow per interval up to max, hold keeps it, shrink lowers it by on_shrink. The deltas live in the override layer (effectiveAutoscale, per workspace, key by key over the spec's on_shrink/on_grow); the spec fields are the defaults. A named row the collector does not print pauses the pipeline on the tick that first finds it (rows are only knowable at runtime, never at start); a value other than the three words holds the pool with the reason under the status. Every decision clamps the pool into [min, max]: below min it rises at once, above max it falls at once. A missing or stale collector counts as warn. A manual pool set suspends autoscale until the panel hands control back.
// A metrics entry of pool_autoscale: the collector and the row its grow/hold/shrink value is read from (e.g. { name: glm-inference-preemptible-pool-metrics, actionRow: action }, the row the collector labels 'Script action').
const autoscaleMetricSchema = z.strictObject({ name: z.string().min(1).max(40), actionRow: z.string().min(1).max(120) });
export const metricEntryName = (m: unknown): string | undefined =>
  typeof m === 'string' ? m : (m && typeof m === 'object' && !Array.isArray(m) && typeof (m as { name?: unknown }).name === 'string' ? (m as { name: string }).name : undefined);
const poolAutoscaleSchema = z.strictObject({
  metrics: z.array(autoscaleMetricSchema).min(1).max(10), // approved metric collector names of the same workspace, each plain or with an actionRow
  every: z.number().int().min(60).max(86_400).default(300), // seconds between two scale decisions
  min: z.number().int().min(1).default(1),
  max: z.number().int().min(1).superRefine((n, ctx) => { if (n > maxPool()) ctx.addIssue({ code: 'custom', message: `max must be at most ${maxPool()}` }); }).default(() => maxPool()),
  on_shrink: z.number().int().min(0).optional(), // the step of a shrink tick: the pool falls by this many (0 holds with the shrink reason); the default is 1, applied by effectiveAutoscale
  on_grow: z.number().int().min(0).optional(), // the step of an ok tick: the pool rises by this many up to max; the default is 1, applied by effectiveAutoscale
});
const specSchema = z.strictObject({
  pipeline: name,
  version: z.number().int().min(1).default(1), // gated by formats() in parse() before this schema runs
  description: z.string().max(200).optional(),
  source: sourceSchema,
  goal: z.strictObject({ done: z.union([z.number().int().min(1), z.literal('all')]) }),
  pool: z.number().int().min(1).superRefine((n, ctx) => { if (n > maxPool()) ctx.addIssue({ code: 'custom', message: `pool must be at most ${maxPool()}` }); }).default(() => getPipelinesConfig().defaults.pool), // the effective value: a pipeline_pool event and a reload both write it
  branch: z.string().min(1).max(200).default('hatari/{{item.slug}}'),
  base: baseName.default('main'),
  reports_dir: absPath.optional(),
  budget_usd: z.number().min(0).optional(),
  arbiter: z.boolean().default(true), // default for every step: false means the server routes a clean verified report (or the final status of a watch step) itself, without waking the arbiter
  // `escalate.rules`: routes one escalation by the SIGNATURE of the failed step report, so infra-class failures can go to the arbiter (which retries them) and money-related ones (rate limit, quota, key expiry) to the user. Checked top down, first match wins; no match or no signature falls back to `escalate.to`. A rule with `to: step:<name>` (an agent or script step) auto-heals instead: the server reruns the failed item into that step, no one answers anything.
  escalate: z.strictObject({
    to: z.enum(['arbiter', 'user', 'both']).default('arbiter'),
    rules: z.array(z.strictObject({
      signature: z.string().regex(/^[A-Za-z0-9_:.?*-]{1,80}$/, 'must be 1 to 80 chars of a-z A-Z 0-9 _ . : - and the wildcards * and ?'),
      to: z.string().max(46).refine((v) => v === 'arbiter' || v === 'user' || v === 'both' || STEP_RULE_TO.test(v), { message: 'must be arbiter, user, both or step:<step name>' }),
    })).max(MAX_ESCALATE_RULES).optional(),
    same_failure: z.number().int().min(1).default(3),
    open_escalations: z.number().int().min(1).default(2),
  }).default({ to: 'arbiter', same_failure: 3, open_escalations: 2 }),
  start: stepName,
  steps: z.record(z.string(), stepSchema),
  checks: z.record(z.string(), checkSchema).optional(),
  pool_autoscale: poolAutoscaleSchema.optional(),
});

export type Spec = z.output<typeof specSchema>;
export type Step = Spec['steps'][string];
export type Item = z.output<typeof itemSchema>;
export type Verdict = 'verified' | 'partial' | 'failed';
export const VERDICTS: readonly Verdict[] = ['verified', 'partial', 'failed'];
// The routing keys of a script step's `on`: an exit code (digits 0-255, no leading zero), the three verdicts or `else`.
export const SCRIPT_ON_KEY = /^(?:0|[1-9][0-9]{0,2}|verified|partial|failed|else)$/;
export const scriptOnKeyError = (k: string) => SCRIPT_ON_KEY.test(k) && /^[0-9]+$/.test(k) && Number(k) > 255
  ? `a script step routes exit codes 0 to 255, not ${k}`
  : 'a script step routes by exit code (a number 0 to 255), verified, partial, failed or else';
// The placeholders a script step's command words may hold: each fills one whole argv word (never split, never a shell). Item text reaches argv only this way.
export const SCRIPT_VARS = ['item.id', 'item.title', 'item.link', 'item.payload', 'item.slug', 'branch', 'base', 'pid', 'ref', 'reports_dir', 'last_report', 'attempt', 'prev_refs'] as const;
export const scriptVarsList = () => SCRIPT_VARS.map((v) => `{{${v}}}`).join(', ');
// Who routes a step: the step's own `arbiter` when it has one, else the pipeline's value.
export const arbiterOf = (s: Spec, step: string) => own(s.steps, step)?.arbiter ?? s.arbiter;

// ---- Squad roles ----
// A spec names a squad role by id; the squad of the workspace turns the id into connection, model and effort at
// spawn time. The squad module is a parallel task and lands apart, so the resolver is injected: `resolve` looks a
// role id up in the squad of the workspace and returns what that role declares (a role without `connection` runs
// through the built-in Anthropic login, whose turns cost the SDK's total_cost_usd), or undefined when the squad has
// no such role. The core tasks wire this helper into the pipeline spawn closure and spawn_agent; an unknown role
// fails the spawn, which pauses the pipeline through the existing failed-spawn path. A step `effort` overrides the
// role's; the returned effort stays in the Jarvis vocabulary, the connection's effort map applies at session start.
export type RoleResolution = { connection?: string; model: string; effort: Effort };
export type RoleResolver = (role: string) => RoleResolution | undefined;
export type ResolvedRoleSpec = { name: string; role?: string } & Partial<RoleResolution>;
export function resolveRoleSpec(a: { name: string; role?: string; effort?: Effort }, resolve: RoleResolver): { ok: true; spec: ResolvedRoleSpec } | { ok: false; error: string } {
  if (!a.role) return { ok: true, spec: { name: a.name } }; // the step names no role: the workspace default, as a step without an agent block before it
  const r = resolve(a.role);
  if (!r) return { ok: false, error: `unknown role "${a.role}"` };
  return { ok: true, spec: { name: a.name, role: a.role, ...r, effort: a.effort ?? r.effort } };
}

export class PipelineSpecError extends Error {
  errors: string[];
  constructor(errors: string[]) { super(errors.join('\n')); this.errors = errors; }
}

// Every key a spec may hold, as dotted paths (`steps.<step>.on.<key>`, `source.items[].id`), read from the schema itself. The authoring skill lists exactly these keys: a test compares the two. An unknown kind of schema node throws, so a new construct cannot drop fields from the list unnoticed.
// RECORD_KEY names what one record's keys stand for: a step, a check, or a key of an `on` routing map (a verdict, an exit code or `else`).
const RECORD_KEY: Record<string, string> = { checks: '<check>', 'steps.<step>.on': '<key>' };
export function specFields(): string[] {
  const out = new Set<string>();
  const walk = (schema: { _zod: { def: any } }, path: string): void => {
    const d = schema._zod.def;
    if (d.type === 'optional' || d.type === 'default') walk(d.innerType, path);
    else if (d.type === 'array') walk(d.element, `${path}[]`);
    else if (d.type === 'union') for (const o of d.options) walk(o, path);
    else if (d.type === 'record') walk(d.valueType, `${path}.${RECORD_KEY[path] ?? '<step>'}`);
    else if (d.type === 'object') for (const [k, v] of Object.entries(d.shape)) { const p = path ? `${path}.${k}` : k; out.add(p); walk(v as never, p); }
    else if (!['string', 'number', 'boolean', 'enum', 'literal'].includes(d.type)) throw new Error(`specFields: unknown schema type ${d.type} at ${path || '(spec)'}`);
  };
  walk(specSchema, '');
  return [...out];
}

// The work branch template: `hatari/` and then lowercase path text around {{item.slug}}. The result must be a safe git branch name, since a step agent receives it in a prompt and runs git with it.
const SLUG = '{{item.slug}}';
function branchError(b: string): string | undefined {
  if (b.startsWith('-')) return 'must not start with -';
  if (!b.startsWith('hatari/')) return 'must start with hatari/';
  if (!b.includes(SLUG)) return `must contain ${SLUG}`;
  const unknown = b.replaceAll(SLUG, '').match(/\{\{[^}]*\}\}/);
  if (unknown) return `unknown placeholder ${unknown[0]}; only ${SLUG} exists`;
  if (!/^[a-z0-9/_.-]+$/.test(b.replaceAll(SLUG, ''))) return `only a-z 0-9 / _ . - and ${SLUG} are allowed`;
  if (/\.\.|\/\/|\/\.|\.lock(\/|$)/.test(b.replaceAll(SLUG, 'x'))) return 'is not a valid git branch name';
  return undefined;
}

// Whether spec text has no `version` key, read the way parse() reads it (any YAML spelling of the key counts); false for text parse() refuses.
export function versionMissing(text: string): boolean {
  try { const js = parseDocument(text).toJS(); return !!js && typeof js === 'object' && readVersion(formats().spec, (js as { version?: unknown }).version).missing; } catch { return false; }
}

// Parses and validates spec text. Throws PipelineSpecError: one line per problem, `<file>:<line>:<col>: ` first (no file part without `file`), then `<key path>: ` for a schema error. The position is the key the problem is about.
type Path = (string | number)[];
export function parse(text: string, file?: string): Spec {
  const lc = new LineCounter(), doc = parseDocument(text, { lineCounter: lc });
  const at = (path: Path) => {
    let node: unknown = doc.contents, off: number | undefined = (node as { range?: number[] } | null)?.range?.[0];
    for (const seg of path) { // the last key or item that exists: a missing key points at its parent
      let next: { range?: number[] | null } | null | undefined, from: { range?: number[] | null } | null | undefined;
      if (isMap(node)) { const pair = node.items.find((p) => String((p.key as { value?: unknown })?.value ?? p.key) === String(seg)); from = pair?.key as typeof from; next = pair?.value as typeof next; }
      else if (isSeq(node)) from = next = node.items[Number(seg)] as typeof next;
      if (!from) break;
      off = from.range?.[0] ?? off; node = next;
    }
    const p = lc.linePos(off ?? 0);
    return `${file ? `${file}:` : ''}${p.line}:${p.col}: `;
  };
  if (doc.errors.length) {
    const p = doc.errors[0].linePos?.[0];
    throw new PipelineSpecError([`${file ? `${file}:` : ''}${p ? `${p.line}:${p.col}` : '1:1'}: ${doc.errors[0].message.split('\n')[0]}`]);
  }
  const js = doc.toJS(), fmt = formats().spec;
  if (js && typeof js === 'object' && !Array.isArray(js)) try { readVersion(fmt, (js as { version?: unknown }).version); } catch (e) { // before any other check: a newer or unreadable file gets this message alone
    if (e instanceof FormatVersionError) throw new PipelineSpecError([`${at(['version'])}version: ${e.message}`]);
    throw e;
  }
  const r = specSchema.safeParse(js);
  if (!r.success) throw new PipelineSpecError(r.error.issues.map((i) => {
    const path = [...i.path] as Path;
    if (i.code === 'unrecognized_keys') path.push(i.keys[0]);
    return `${at(path)}${i.path.join('.') || '(spec)'}: ${i.message}`;
  }));
  const s = r.data, errs: string[] = [], bad = (path: Path, msg: string) => errs.push(`${at(path)}${path.join('.')}: ${msg}`);
  const names = Object.keys(s.steps);
  for (const n of names) { const r = stepName.safeParse(n); if (!r.success) bad(['steps', n], r.error.issues[0].message); }
  if (names.length > MAX_STEPS) bad(['steps'], `at most ${MAX_STEPS} steps, got ${names.length}`);
  if (!names.includes(s.start)) bad(['start'], `unknown step "${s.start}"`);
  const be = branchError(s.branch);
  if (be) bad(['branch'], be);
  if (s.pool_autoscale && s.pool_autoscale.min > s.pool_autoscale.max) bad(['pool_autoscale', 'min'], `min ${s.pool_autoscale.min} is above max ${s.pool_autoscale.max}`);
  if (s.source.kind === 'counter' && s.goal.done === 'all') bad(['goal', 'done'], '"all" needs a source that ends; a counter source needs a number');
  if (s.source.kind === 'list' && !!s.source.items === !!s.source.file) bad(['source'], 'a list source needs exactly one of items or file');
  if (s.source.kind === 'list' && s.source.items && s.source.items.length > maxItems()) bad(['source', 'items'], `at most ${maxItems()} items (limits.maxItems of pipelines.json), got ${s.source.items.length}`);
  if (s.source.kind === 'list' && s.source.items) {
    const seen = new Set<string>();
    for (const [i, it] of s.source.items.entries()) { if (seen.has(it.id)) bad(['source', 'items', i, 'id'], `duplicate id "${it.id}"`); seen.add(it.id); }
  }
  if (names.includes(s.start) && s.steps[s.start].kind === 'watch') bad(['start'], `the start step "${s.start}" is a watch step: a new item has no external id to wait on yet, so start with an agent or script step`);
  for (const [i, r] of (s.escalate.rules ?? []).entries()) if (r.to.startsWith('step:')) {
    const t = r.to.slice(5);
    if (!names.includes(t)) bad(['escalate', 'rules', i, 'to'], `unknown step "${t}"; steps: ${names.join(', ')}`);
    else if (s.steps[t].kind === 'watch') bad(['escalate', 'rules', i, 'to'], `step "${t}" is a watch step: it waits on an external id only a report can give, so an auto-heal cannot rerun an item into it`);
  }
  const known = (t: string) => (TERMINALS as readonly string[]).includes(t) || names.includes(t);
  for (const [n, st] of Object.entries(s.steps)) {
    if (st.kind === 'agent') {
      if (!st.prompt) bad(['steps', n, 'prompt'], 'an agent step needs a prompt');
      if (st.status_source) bad(['steps', n, 'status_source'], 'only a watch step has one');
      if (st.command) bad(['steps', n, 'command'], 'only a script step has one');
      if (st.timeout_s !== undefined) bad(['steps', n, 'timeout_s'], 'only a script step has one');
      if (st.system_prompt && /\{\{([a-z_.]+)\}\}/.test(st.system_prompt)) bad(['steps', n, 'system_prompt'], 'is static: put variable data into prompt'); // other `{{` text, such as ${{ secrets.X }}, is plain text
    } else if (st.kind === 'watch') {
      if (!st.status_source) bad(['steps', n, 'status_source'], 'a watch step needs a status_source');
      if (st.prompt || st.system_prompt || st.agent) bad(['steps', n], 'a watch step has no prompt, system_prompt or agent');
      if (st.command) bad(['steps', n, 'command'], 'only a script step has one');
      if (st.timeout_s !== undefined) bad(['steps', n, 'timeout_s'], 'only a script step has one');
    } else {
      if (!st.command) bad(['steps', n, 'command'], 'a script step needs command: the argv of the command, one word per entry, never a shell line');
      if (st.prompt || st.system_prompt || st.agent) bad(['steps', n], 'a script step has no prompt, system_prompt or agent: the command is the work');
      if (st.status_source) bad(['steps', n, 'status_source'], 'a script step has no status_source: it runs a command, it does not wait on one');
      if (st.arbiter === true) bad(['steps', n, 'arbiter'], 'a script step carries no report to judge: the server applies its move itself, so arbiter: true is meaningless (arbiter: false changes nothing)');
      for (const [i, w] of (st.command ?? []).entries()) for (const m of w.matchAll(/\{\{([a-z_.]+)\}\}/g))
        if (!(SCRIPT_VARS as readonly string[]).includes(m[1])) bad(['steps', n, 'command', i], `unknown placeholder {{${m[1]}}}; ${scriptVarsList()} exist`);
    }
    for (const [v, t] of Object.entries(st.on)) {
      if (t && !known(t)) bad(['steps', n, 'on', v], `unknown target "${t}"`);
      if (st.kind === 'script') { if (!SCRIPT_ON_KEY.test(v) || (/^[0-9]+$/.test(v) && Number(v) > 255)) bad(['steps', n, 'on', v], scriptOnKeyError(v)); }
      else if (!(VERDICTS as readonly string[]).includes(v)) bad(['steps', n, 'on', v], `unknown key "${v}": an ${st.kind} step routes verified, partial and failed only`);
    }
    if (st.on_exhausted === 'done') bad(['steps', n, 'on_exhausted'], 'done is not allowed (an item that ran out of attempts is not finished; the arbiter can still finish one by hand with resolve done); use escalate, skip or a step');
    else if (!known(st.on_exhausted)) bad(['steps', n, 'on_exhausted'], `unknown target "${st.on_exhausted}"`);
  }
  const checks = Object.entries(s.checks ?? {});
  if (checks.length > MAX_CHECKS) bad(['checks'], `at most ${MAX_CHECKS} checks, got ${checks.length}`);
  for (const [n, c] of checks) {
    const nr = name.safeParse(n);
    if (!nr.success) bad(['checks', n], nr.error.issues[0].message);
    if (c.every && Number.isNaN(everyS(c.every))) bad(['checks', n, 'every'], 'must be from 15s to 1h');
    for (const t of c.steps ?? []) if (!names.includes(t)) bad(['checks', n, 'steps'], `unknown step "${t}"`);
    const unknown = c.id.replace(/\{\{([a-z_.]+)\}\}/g, (m, k) => (CHECK_VARS.includes(k) ? '' : m)).match(/\{\{[^}]*\}\}/);
    if (unknown) bad(['checks', n, 'id'], `unknown placeholder ${unknown[0]}; ${CHECK_VARS.map((v) => `{{${v}}}`).join(', ')} exist`);
    const seen = new Set<string>();
    for (const [i, col] of c.columns.entries()) { if (seen.has(col.key)) bad(['checks', n, 'columns', i, 'key'], `duplicate column key "${col.key}"`); seen.add(col.key); }
  }
  if (errs.length) throw new PipelineSpecError(errs);
  return s;
}

// ---- Events and state ----
export type PipelineEvent =
  | { type: 'pipeline_started'; pid: string; name: string; spec: Spec; specVersion?: number; /* the spec format version the file had at start; a log without it reads spec.version, or 1 */ specHash?: string; file?: string; at: number }
  | { type: 'pipeline_reloaded'; pid: string; spec: Spec; specVersion?: number; specHash?: string; reason?: 'auto'; at: number } // the spec file was read again: the new spec replaces the snapshot; reason: 'auto' says the server applied a changed file on its own
  | { type: 'pipeline_item_added'; pid: string; item: Item; branch: string; agent?: string; at: number }
  | { type: 'pipeline_moved'; pid: string; item: string; from: string; to: string; verdict: Verdict | 'resolve' | 'retry'; attempt: number; agent?: string; ref?: string; report?: string; signature?: string; costUsd?: number; note?: string; resolve?: boolean; heal?: true; retry?: boolean; rerun?: true; parked?: true; exit?: number; at: number } // rerun: a resolve that starts a skipped or done item again: its ref moves to prevRefs. heal: an auto-heal (an escalate.rules entry with to: step:<name>): the server reran the failed item into `to` itself, so it was never escalated and no one answers; the move reads like a resolve (attempts reset) and it.heals counts it. parked: the agent that ended step `from` waits in that step's pool for the next item (costUsd is its spend since its last charge). exit: the raw exit code of a script step's command (additive; no exit field when it has none: a timeout or a failed spawn)
  | { type: 'pipeline_rerun_queued'; pid: string; item: string; resolve: 'retry' | `step:${string}`; ref?: string; refReuse?: true; at: number } // a skipped item waits for a free pool slot to be rerun: it goes before the queue and the source
  | { type: 'pipeline_rerun_dropped'; pid: string; item: string; note: string; at: number } // a waiting rerun could not start and was given up: the item stays skipped
  | { type: 'pipeline_item_queued'; pid: string; item: Item; pos?: number; at: number } // the arbiter added an item by hand: it waits in `queue` until refill() has room for it
  | { type: 'pipeline_item_unqueued'; pid: string; item: string; note?: string; at: number } // the arbiter removed an item from `queue` before it started (resolve skip): it never existed in `items`
  | { type: 'pipeline_source'; pid: string; agent?: string; exhausted?: boolean; costUsd?: number; at: number } // agent source: with `agent`, an intake agent started; without, the intake agent ended (its spend in costUsd); `exhausted` says no items are left
  | { type: 'pipeline_dispatched'; pid: string; item: string; step: string; agent: string; at: number } // a queued item at a serial step got its agent: no attempt, no history, its place in the queue is kept
  | { type: 'pipeline_agent_released'; pid: string; agent: string; reason: 'rotated' | 'item' | 'reload' | 'ended'; costUsd?: number; at: number } // a reusable agent left the pool or was not parked (limits hit); the server stops it
  | { type: 'pipeline_advanced'; pid: string; item: string; step: string; to: string; agent?: string; source: 'auto'; at: number } // the server moved the item itself (a step with arbiter: false): on a clean verified report (agent steps, agent named) or on the final status of a watched row (watch steps, no agent). The move itself is the pipeline_moved event before it. A record only: it changes no state (a log of the same event under its older name is ignored)
  | { type: 'pipeline_pool'; pid: string; pool: number; source?: 'auto'; reason?: string; at: number } // the user set the pool size in the panel: it overrides the spec file's value until the pipeline ends. source: auto says autoscale wrote it; a manual event (no source) suspends autoscale of a spec with a pool_autoscale section. reason (autoscale only): what held or shrank the pool, on the first tick of each episode, on each change of the action inside it, and on every repeated shrink tick
  | { type: 'pipeline_autoscale'; pid: string; on: boolean; at: number } // the panel handed the pool back to autoscale (on: true) after a manual set suspended it; a record: on: false is the same suspension a manual pool event causes
  | { type: 'pipeline_stopped'; pid: string; reason: 'user' | 'goal' | 'exhausted' | 'budget' | 'paused' | 'resumed'; note?: string; costUsd?: number; at: number }; // costUsd: spend of the agents this stop ended

export type ItemState = {
  item: Item; branch: string; seq: number; entered: number; /* its place in a step's queue: the value of PipelineState.entries when it entered the step */ step: string; state: 'in_flight' | 'done' | 'skipped' | 'escalated';
  attempts: Record<string, number>; agent?: string; ref?: string; lastReport?: string; reason?: string; escTo?: Spec['escalate']['to']; /* an escalated item: who answers it (an escalate.rules match may differ from the pipeline's escalate.to) */
  stepAt?: number; /* wall-clock ms when the item's current step began: added, moved into a step, retried with a new agent, or dispatched its serial agent. The panel and the dialog paint the row's live duration from it; every event carries `at`, so a rebuild from the log gets the same value */
  prevRefs?: string[]; /* the refs of earlier runs, oldest first, last MAX_PREV_REFS */ rerunCount?: number; // reruns of a skipped or done item so far
  heals?: Record<string, number>; /* signature -> consecutive auto-heals of this item (an escalate.rules step rule): at escalate.same_failure the next failure of that class escalates and pauses the pipeline; a hand resolve clears the counts */
  history: { step: string; verdict: string; at: number }[]; // last MAX_HISTORY
};
export type PipelineState = {
  pid: string; spec: Spec; startedVersion: number; /* spec format version when the run started: a reload does not change it */ file?: string; specHash?: string; /* the spec file and the hash of its text when the snapshot was taken */ status: 'running' | 'paused' | 'done' | 'stopped'; pauseNote?: string; poolSet?: number; /* pool set in the panel; a reload keeps it */ autoscale?: 'active' | 'suspended'; /* only a spec with a pool_autoscale section: who owns the pool now; undefined when the spec (after a reload too) has no section */ sourceExhausted: boolean; intake?: string; /* the intake agent of an agent source while it works */
  counts: { done: number; skipped: number; escalated: number; inFlight: number; n: number };
  spendUsd: number;
  progressAt: number; // when the pipeline started or an item last reached done
  spawned: number; // step agents started so far: one per item added and per step entered (a serial step counts at dispatch)
  entries: number; // counter of step entries (item added, move into another step): ItemState.entered
  signatures: Record<string, string[]>; // signature -> item ids
  finished: string[]; // ids of done and skipped items, oldest first
  items: Record<string, ItemState>;
  reruns: { item: string; resolve: 'retry' | `step:${string}`; ref?: string; refReuse?: true }[]; // skipped (or done) items waiting for a slot to rerun, oldest first; refill() and settle take them before `queue`
  queue: Item[]; // items added by hand that wait for room; refill() takes them before the source
  parked: Record<string, string[]>; // step -> idle agents that wait for the next item of that step (reuse)
  served: Record<string, string[]>; // reusable agent -> ids of the items it was bound to, oldest first
  charged: Record<string, number>; // agent -> spend already booked to the pipeline (an agent serves several items: only the rest is new)
};

// Ids, step names and signatures come from specs and agents: look them up as own keys only, so `constructor` or `toString` is never a hit and `__proto__` is a plain key.
const setOwn = <T>(o: Record<string, T>, k: string, v: T) => void Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);
export const itemOf = (st: PipelineState, id: string) => own(st.items, id);
const listItems = (s: Spec) => (s.source.kind === 'list' ? s.source.items ?? [] : []);
// A list source is exhausted when every entry was added. An agent source ends by a pipeline_source event with `exhausted`: apply() keeps that flag and never recomputes it. A counter never ends.
// Items are tracked by id, never by position: a line added or re-added anywhere in the list is picked up once, whatever was started before.
const nextListItem = (st: PipelineState) => listItems(st.spec).find((it) => !itemOf(st, it.id) && !st.queue.some((q) => q.id === it.id)); // an id in the queue is taken: it starts once, from the queue
const exhaustedAfter = (st: PipelineState) => st.spec.source.kind === 'list' ? !nextListItem(st) : st.spec.source.kind === 'agent' && st.sourceExhausted;

// ---- Agent reuse ----
export type Reuse = { items: number; tokens: number; usd?: number };
export const reuseOf = (s: Step | undefined): Reuse | undefined => { const r = s?.agent?.reuse; return r ? { items: REUSE_ITEMS, tokens: REUSE_TOKENS, ...(r === true ? {} : Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined))) } : undefined; };
export const parkedCount = (st: PipelineState) => Object.values(st.parked).reduce((n, l) => n + l.length, 0);
const isParked = (st: PipelineState, agent: string) => Object.values(st.parked).some((l) => l.includes(agent));
export const servedBy = (st: PipelineState, agent: string) => own(st.served, agent) ?? [];
// Binds an agent to an item at `step`: takes it out of the pools and records the item it serves. True when it was parked, i.e. no new agent was started.
function bindAgent(st: PipelineState, agent: string, item: string, step: string): boolean {
  const reused = isParked(st, agent);
  if (reused) for (const k of Object.keys(st.parked)) st.parked[k] = st.parked[k].filter((x) => x !== agent);
  if (reuseOf(own(st.spec.steps, step))) { const l = own(st.served, agent) ?? []; if (!l.includes(item)) l.push(item); setOwn(st.served, agent, l); }
  return reused;
}
// The parked agents that may take `item` at `step`: the step's pool; a step with its own item worktree only takes back the agent of the same item. The caller checks that an agent is still idle and has the model and effort.
export function pick(st: PipelineState, step: string, item: string): string[] {
  const s = own(st.spec.steps, step), list = own(st.parked, step) ?? [];
  if (!reuseOf(s)) return [];
  return s!.workdir === 'item' ? list.filter((a) => servedBy(st, a).at(-1) === item) : [...list];
}
// Why the agent that ended `step` is not parked (undefined: it may be): a limit that rotates it out, or a full pool or live cap.
export function parkLimit(st: PipelineState, step: string, agent: string, used: { tokens: number; costUsd: number }): string | undefined {
  const r = reuseOf(own(st.spec.steps, step));
  if (!r) return 'step has no reuse';
  if (servedBy(st, agent).length >= r.items) return `served ${r.items} items`;
  if (used.tokens >= r.tokens) return `context ${used.tokens} tokens, limit ${r.tokens}`;
  if (r.usd !== undefined && used.costUsd >= r.usd) return `spend $${used.costUsd.toFixed(2)}, limit $${r.usd}`;
  if ((own(st.parked, step) ?? []).length >= st.spec.pool) return `pool of ${st.spec.pool} parked agents is full`;
  const live = Object.values(st.items).filter((i) => i.state === 'in_flight' && i.agent).length;
  if (live + parkedCount(st) >= st.spec.pool * LIVE_FACTOR) return 'live agent cap reached';
  return undefined;
}
// Spend of an agent not yet booked to the pipeline.
export const unbooked = (st: PipelineState, agent: string, total: number | undefined) => (total === undefined ? undefined : Math.max(0, total - (own(st.charged, agent) ?? 0)));
const charge = (st: PipelineState, agent: string | undefined, usd: number | undefined) => { if (agent && usd) setOwn(st.charged, agent, (own(st.charged, agent) ?? 0) + usd); };

// ---- Serial steps ----
export const isSerial = (st: PipelineState, step: string) => !!own(st.spec.steps, step)?.agent?.serial;
// An item in line at a serial step: in flight and no agent yet. Never "no agent" alone: items of other steps may have none.
export const queued = (st: PipelineState, it: ItemState) => it.state === 'in_flight' && !it.agent && isSerial(st, it.step);
// The items at step `s` that are in flight or escalated, oldest entry first.
export const queueOf = (st: PipelineState, s: string) => Object.values(st.items).filter((i) => i.step === s && (i.state === 'in_flight' || i.state === 'escalated')).sort((a, b) => a.entered - b.entered);
// An agent works at `s`. Parked agents do not count.
export const occupied = (st: PipelineState, s: string) => Object.values(st.items).some((i) => i.step === s && i.state === 'in_flight' && !!i.agent);
// The escalated item at the head of serial step `s`'s line, whatever the cause: it blocks nothing (the step works the items behind it), it only keeps its place, so a resolve back into the step puts it before them again. Only items at `s` itself, never at a later step.
export const blocker = (st: PipelineState, s: string) => queueOf(st, s).find((i) => i.state === 'escalated');
// The item to hand an agent to, per serial step: the head of the line, when the step is free. An escalated item ahead in the line holds the step's slot but no agent, so it never keeps the next one waiting.
export function dispatchPlan(st: PipelineState): { item: string; step: string }[] {
  if (st.status !== 'running') return [];
  return Object.keys(st.spec.steps).filter((s) => isSerial(st, s) && !occupied(st, s)).flatMap((step) => { const head = queueOf(st, step).find((i) => queued(st, i)); return head ? [{ item: head.item.id, step }] : []; });
}
const retrying = (st: PipelineState, i: ItemState) => i.state === 'in_flight' && !queued(st, i) && (own(i.attempts, i.step) ?? 1) >= 2;

// A signature that names no failure (empty, `none`, `none:none`, `n/a`) is no signature: it must never count as a repeat. Normalised at the one place that reads it.
export const sigOf = (s: string | undefined) => { const t = s?.trim(); return t && !t.split(/[:\s]+/).every((w) => !w || /^(none|null|nil|n\/a|na|-)$/i.test(w)) ? t : undefined; };

// Who answers an escalation with this signature: the first escalate.rules entry whose pattern matches (whole signature, case-insensitive, * and ? wildcards), else the pipeline's `to`. A signature that names no failure (sigOf) matches no rule; a spec without rules behaves as before. A step rule (to: step:<name>) heals instead of routing: an escalation it leaves open (the heal limit tripped, a cap in the way) falls back to the pipeline's `to`.
const sigGlob = (p: string) => new RegExp(`^${p.split('*').map((s) => s.replace(/\./g, '\\.').replace(/\?/g, '.')).join('.*')}$`, 'i');
const isRoute = (t: string): t is Spec['escalate']['to'] => t === 'arbiter' || t === 'user' || t === 'both';
export const escalateToOf = (s: Spec, signature: string | undefined): Spec['escalate']['to'] => {
  const sig = sigOf(signature);
  if (!sig) return s.escalate.to;
  for (const r of s.escalate.rules ?? []) if (sigGlob(r.signature).test(sig)) return isRoute(r.to) ? r.to : s.escalate.to;
  return s.escalate.to;
};
// The step an auto-heal rule (to: step:<name>) reruns a failing item into instead of escalating, or undefined: no rule matches, the first match routes (arbiter, user or both) or names a step the spec does not have. First match wins, like escalateToOf; parse keeps the step real and not a watch step, a reload re-checks it.
export const healStepOf = (s: Spec, signature: string | undefined): string | undefined => {
  const sig = sigOf(signature);
  if (!sig) return undefined;
  for (const r of s.escalate.rules ?? []) if (sigGlob(r.signature).test(sig)) return r.to.startsWith('step:') && Object.hasOwn(s.steps, r.to.slice(5)) ? r.to.slice(5) : undefined;
  return undefined;
};

// Applies one event to a state in place. A started event makes a fresh state.
export function apply(st: PipelineState | undefined, ev: PipelineEvent): PipelineState {
  if (ev.type === 'pipeline_started') {
    const s: PipelineState = { pid: ev.pid, spec: ev.spec, startedVersion: ev.specVersion ?? ev.spec.version ?? 1, file: ev.file, specHash: ev.specHash, status: 'running', sourceExhausted: false, autoscale: ev.spec.pool_autoscale ? 'active' : undefined, counts: { done: 0, skipped: 0, escalated: 0, inFlight: 0, n: 0 }, spendUsd: 0, progressAt: ev.at, spawned: 0, entries: 0, signatures: {}, finished: [], items: {}, queue: [], reruns: [], parked: {}, served: {}, charged: {} };
    s.sourceExhausted = exhaustedAfter(s);
    return s;
  }
  if (!st) throw new Error(`${ev.type} before pipeline_started`);
  const c = st.counts;
  if (ev.type === 'pipeline_reloaded') {
    st.spec = st.poolSet === undefined ? ev.spec : { ...ev.spec, pool: st.poolSet }; // the pool set in the panel wins over the file
    st.specHash = ev.specHash;
    st.autoscale = st.spec.pool_autoscale ? st.autoscale ?? 'active' : undefined; // a section that arrives by reload starts active; the flag stays when the section stays
  } else if (ev.type === 'pipeline_pool') {
    st.spec = { ...st.spec, pool: ev.pool }; st.poolSet = ev.pool;
    if (st.spec.pool_autoscale) st.autoscale = ev.source === 'auto' ? 'active' : 'suspended'; // a manual set takes the pool away from autoscale
  } else if (ev.type === 'pipeline_autoscale') {
    if (st.spec.pool_autoscale) st.autoscale = ev.on ? 'active' : 'suspended';
  }
  else if (ev.type === 'pipeline_rerun_dropped') {
    st.reruns = (st.reruns ?? []).filter((r) => r.item !== ev.item);
  } else if (ev.type === 'pipeline_rerun_queued') {
    const s0 = itemOf(st, ev.item)?.state;
    if (s0 === 'skipped' || s0 === 'done') st.reruns = [...(st.reruns ?? []).filter((r) => r.item !== ev.item), { item: ev.item, resolve: ev.resolve, ...(ev.ref !== undefined && { ref: ev.ref }), ...(ev.refReuse && { refReuse: true as const }) }]; // the ref of a rerun into a watch step waits with it
  } else if (ev.type === 'pipeline_item_queued') {
    if (!itemOf(st, ev.item.id) && !st.queue.some((q) => q.id === ev.item.id)) st.queue.splice(Math.min(ev.pos ?? st.queue.length, st.queue.length), 0, ev.item);
  } else if (ev.type === 'pipeline_item_unqueued') {
    st.queue = st.queue.filter((q) => q.id !== ev.item);
  } else if (ev.type === 'pipeline_item_added') {
    st.queue = st.queue.filter((q) => q.id !== ev.item.id);
    if (itemOf(st, ev.item.id)) return st; // a replayed duplicate changes nothing
    setOwn(st.items, ev.item.id, { item: ev.item, branch: ev.branch, seq: ++c.n, entered: ++st.entries, step: st.spec.start, state: 'in_flight', attempts: { [st.spec.start]: 1 }, agent: ev.agent, stepAt: ev.at, history: [] });
    c.inFlight++;
    if (ev.agent ? !bindAgent(st, ev.agent, ev.item.id, st.spec.start) : isAgentStep(st, st.spec.start) && !isSerial(st, st.spec.start)) st.spawned++; // an item queued at a serial step has no agent yet: dispatch counts it; a script start step starts no agent, so it counts in no cap
  } else if (ev.type === 'pipeline_dispatched') {
    const it = itemOf(st, ev.item);
    if (!it || it.state !== 'in_flight' || it.step !== ev.step || it.agent) return st;
    it.agent = ev.agent;
    it.stepAt = ev.at; // the item left the line: its run at the serial step begins with the agent
    if (!bindAgent(st, ev.agent, ev.item, ev.step)) st.spawned++;
  } else if (ev.type === 'pipeline_moved') {
    const it = itemOf(st, ev.item);
    if (!it) return st;
    if (ev.retry) { st.spendUsd += ev.costUsd ?? 0; charge(st, it.agent, ev.costUsd); it.agent = ev.agent; it.stepAt = ev.at; if (!(ev.agent && bindAgent(st, ev.agent, ev.item, it.step))) st.spawned++; return st; } // the same step again with a new agent: no attempt, no history
    if (st.reruns?.length) st.reruns = st.reruns.filter((r) => r.item !== ev.item);
    if (it.state === 'escalated') { c.escalated--; c.inFlight++; it.state = 'in_flight'; it.reason = undefined; it.escTo = undefined; }
    else if (it.state === 'skipped' && ev.resolve) { c.skipped--; c.inFlight++; it.state = 'in_flight'; st.finished = st.finished.filter((id) => id !== ev.item); } // a rerun of a skipped item
    else if (it.state === 'done' && ev.resolve) { c.done--; c.inFlight++; it.state = 'in_flight'; it.reason = undefined; st.finished = st.finished.filter((id) => id !== ev.item); } // a rerun of a done item
    if (ev.rerun) { if (it.ref !== undefined) it.prevRefs = [...(it.prevRefs ?? []), it.ref].slice(-MAX_PREV_REFS); it.ref = undefined; it.rerunCount = (it.rerunCount ?? 0) + 1; } // the new run reports its own ref
    if (ev.resolve) {
      it.attempts = {};
      const hsig = sigOf(ev.signature);
      if (ev.heal && hsig) { const h = it.heals ?? {}; setOwn(h, hsig, (own(h, hsig) ?? 0) + 1); it.heals = h; } // an auto-heal: the per-signature count decides when the next failure of the same class escalates instead
      else if (!ev.heal) it.heals = undefined; // a hand resolve: a human takes the item, the auto-heal counts start over
    }
    it.history = [...it.history, { step: ev.from, verdict: ev.verdict, at: ev.at }].slice(-MAX_HISTORY);
    st.spendUsd += ev.costUsd ?? 0;
    const prev = it.agent;
    charge(st, prev, ev.costUsd);
    it.agent = ev.agent; // the agent of the step entered; none for a terminal
    if (ev.ref !== undefined) it.ref = ev.ref;
    if (ev.report !== undefined) it.lastReport = ev.report;
    const sig = sigOf(ev.signature);
    if (sig && !ev.heal) { if (!own(st.signatures, sig)) setOwn(st.signatures, sig, []); const ids = st.signatures[sig]; if (!ids.includes(ev.item)) ids.push(ev.item); } // an auto-heal reports a failure the rule already answers: it counts toward the per-item heal limit, never toward same_failure
    if (ev.to === 'done' || ev.to === 'skip') {
      if (ev.to === 'done') st.progressAt = ev.at;
      if (ev.to === 'done' && ev.resolve && ev.note) it.reason = ev.note; // done by hand: the status shows why
      it.state = ev.to === 'done' ? 'done' : 'skipped'; c.inFlight--; c[ev.to === 'done' ? 'done' : 'skipped']++; st.finished.push(ev.item);
    } else if (ev.to === 'escalate') {
      it.state = 'escalated'; it.reason = ev.note;
      { const to = escalateToOf(st.spec, ev.signature); if (to !== st.spec.escalate.to) it.escTo = to; } // kept only when a rule routed it elsewhere: payloads of rule-less specs stay byte-for-byte as before
      c.inFlight--; c.escalated++;
    } else {
      if (ev.to !== ev.from) it.entered = ++st.entries; // a move inside the step keeps the place in line
      it.step = ev.to; it.stepAt = ev.at; it.attempts[ev.to] = (own(it.attempts, ev.to) ?? 0) + 1;
      if (st.spec.steps[ev.to]?.kind === 'agent' && (ev.agent ? !bindAgent(st, ev.agent, ev.item, ev.to) : !isSerial(st, ev.to))) st.spawned++;
    }
    if (ev.parked && prev) setOwn(st.parked, ev.from, [...(own(st.parked, ev.from) ?? []), prev]);
  } else if (ev.type === 'pipeline_agent_released') {
    st.spendUsd += ev.costUsd ?? 0;
    charge(st, ev.agent, ev.costUsd);
    for (const k of Object.keys(st.parked)) st.parked[k] = st.parked[k].filter((x) => x !== ev.agent);
    setOwn(st.served, ev.agent, []);
  } else if (ev.type === 'pipeline_source') {
    st.spendUsd += ev.costUsd ?? 0;
    st.intake = ev.agent;
    if (ev.agent) st.spawned++;
    if (ev.exhausted) st.sourceExhausted = true;
  } else if (ev.type === 'pipeline_stopped') {
    st.spendUsd += ev.costUsd ?? 0;
    if (ev.reason === 'user') st.status = 'stopped';
    else if (ev.reason === 'goal' || ev.reason === 'exhausted') st.status = 'done';
    else if (ev.reason === 'resumed') { st.status = 'running'; st.pauseNote = undefined; } else { st.status = 'paused'; st.pauseNote = ev.note ?? (ev.reason === 'paused' ? undefined : ev.reason); }
  } else return st; // an event type this version does not know (a log of a newer server): ignored, never read as a stop
  st.sourceExhausted = exhaustedAfter(st);
  return st;
}

export function reduce(events: PipelineEvent[]): PipelineState {
  let st: PipelineState | undefined;
  for (const ev of events) st = apply(st, ev);
  if (!st) throw new Error('no pipeline_started event');
  return st;
}

// ---- Moves ----
export type Move = {
  item: string; verdict?: Verdict; report?: string; ref?: string; signature?: string; costUsd?: number;
  agent?: string; // the agent that reported: required when one is bound to the item, and must be that one (not for a resolve: an escalated item has none)
  nextAgent?: string; // the agent the caller spawned for the step entered
  exit?: number; // a script step: the raw exit code of its command; it routes first, before the classification
  log?: string; // a script step: the file the command's output went to; an escalation reason names it
  retry?: boolean; // runs the step of an item in progress again with a new agent, without using an attempt: for an agent that was cut off (a server restart)
  resolve?: 'retry' | 'skip' | 'done' | `step:${string}`; // answers an escalated item and resets its attempts; skip also takes an item in line at a serial step out of the line; done finishes an escalated or skipped item without a step agent (needs note)
  note?: string; // why the item was resolved by hand: kept with the move, and for done shown in the status
  reusable?: (step: string) => boolean; // the caller has an idle parked agent that could take the item at this step: no new agent starts, so no cap counts it
  rerun?: boolean; // required to rerun a done item with resolve retry or step:<name> (allowed for a skipped item)
  refReuse?: boolean; // allows a ref another item of the pipeline holds or held
  holdDone?: string; // set by the caller when the work of an item that would reach done could not be collected: the item escalates with this note instead
};
export type AdvanceResult =
  | { ok: true; events: PipelineEvent[]; to: string; attempt: number; escalations: string[]; notices: string[]; healed?: { sig: string; n: number } } // healed: the move was an auto-heal (an escalate.rules step rule): the signature it matched and which heal of the item this is
  | { ok: false; error: string };

// Hard caps against a runaway loop, whatever the spec says: live step agents at most pool x 10, agents started in all at most goal x 8 (done: all: 20 per listed item, 400 for an agent source).
export const LIVE_FACTOR = 10, SPAWN_FACTOR = 8;
export const spawnLimit = (st: PipelineState) => {
  const g = st.spec.goal.done, src = st.spec.source;
  return g === 'all' ? (src.kind === 'list' ? 20 * listItems(st.spec).length : 400) : g * SPAWN_FACTOR;
};
// The reason no further step agent may start now, or undefined. `extra` agents are about to start besides the live ones, `leaving` of the live ones are about to stop.
// A pause note of a budget pause, old ("budget") or new ("Paused at budget ...").
const budgetPause = (st: PipelineState) => st.status === 'paused' && (st.pauseNote === 'budget' || /^Paused at budget/.test(st.pauseNote ?? ''));
export function capHit(st: PipelineState, extra = 1, leaving = 0): string | undefined {
  if (budgetPause(st)) return 'budget reached: the pipeline is paused, resume it to start more step agents';
  if (st.spawned + extra > spawnLimit(st)) return `spawn cap reached: ${st.spawned} step agents started, limit ${spawnLimit(st)}`;
  const live = Object.values(st.items).filter((i) => i.state === 'in_flight' && i.agent).length + parkedCount(st);
  if (live - leaving + extra > st.spec.pool * LIVE_FACTOR) return `live agent cap reached: limit ${st.spec.pool * LIVE_FACTOR}`;
  return undefined;
}

const stepMax = (st: PipelineState, step: string) => own(st.spec.steps, step)?.max_attempts ?? DEFAULT_MAX_ATTEMPTS;
const isStep = (st: PipelineState, t: string) => Object.hasOwn(st.spec.steps, t);
const isAgentStep = (st: PipelineState, t: string) => isStep(st, t) && st.spec.steps[t].kind === 'agent'; // a watch step starts no agent: it waits on an external status
// The verdict an external status suggests for a watch step: the arbiter confirms it with pipeline_advance. A status that is not final suggests none.
export const externalVerdict = (status: string): Verdict | undefined => (status === 'done' ? 'verified' : status === 'failed' || status === 'stopped' ? 'failed' : undefined);
const fmt = (n: number) => (n < 10 ? n.toFixed(2) : String(Math.round(n)));

// Resolves a target for an item that has `attempts`: a step whose attempts are used up goes to its on_exhausted; an exhausted fallback step escalates.
function enter(st: PipelineState, attempts: Record<string, number>, t: string): { to: string; note?: string } {
  if (!isStep(st, t)) return { to: t };
  if ((own(attempts, t) ?? 0) < stepMax(st, t)) return { to: t };
  const ex = st.spec.steps[t].on_exhausted;
  if (isStep(st, ex) && (own(attempts, ex) ?? 0) >= stepMax(st, ex)) return { to: 'escalate', note: `step ${t} and ${ex} attempts used up` };
  return { to: ex, note: ex === 'escalate' ? `step ${t} attempts used up (${stepMax(st, t)})` : undefined };
}
export const allowedMoves = (st: PipelineState, step: string) => Object.entries(st.spec.steps[step].on).map(([v, t]) => `${v} -> ${t}`).join(', ') || 'none (every verdict escalates)';

// The pause event and escalation when spend crosses the budget, the notice when it crosses 80%. A cost arrives with a step move or with the report of an intake agent.
function budgetCheck(st: PipelineState, before: number, after: number, at: number): { events: PipelineEvent[]; escalations: string[]; notices: string[] } {
  const out = { events: [] as PipelineEvent[], escalations: [] as string[], notices: [] as string[] }, limit = st.spec.budget_usd;
  if (!limit) return out;
  if (before < limit && after >= limit) {
    out.events.push({ type: 'pipeline_stopped', pid: st.pid, reason: 'budget', note: `Paused at budget $${fmt(limit)} (spent $${fmt(after)})`, at });
    out.escalations.push(`ESCALATE: budget $${fmt(limit)} reached (spent $${fmt(after)}); pipeline paused`);
  } else if (before < limit * 0.8 && after >= limit * 0.8) out.notices.push(`budget: $${fmt(after)} of $${fmt(limit)} spent (80%)`);
  return out;
}

// Checks one move and returns the events it causes, or an error that lists the allowed moves. Does not change `st` and does not refill: apply the events, then call refill().
export function advance(st: PipelineState, m: Move, at: number): AdvanceResult {
  const bad = (error: string): AdvanceResult => ({ ok: false, error });
  const it = itemOf(st, m.item);
  if (st.status === 'done' || st.status === 'stopped') return bad(`pipeline ${st.pid} is ${st.status}${m.resolve && it?.state === 'skipped' ? `: a skipped item can be rerun only while the pipeline runs, so item ${m.item} stays skipped` : ''}`);
  if (!it) { const w = waitingIds(st); return bad(`unknown item "${m.item}" in pipeline ${st.pid}${w.length ? `; waiting: ${w.join(', ')}` : ''}`); }
  const base = { type: 'pipeline_moved' as const, pid: st.pid, item: m.item, from: it.step, at };
  const spendBefore = st.spendUsd;
  let ev: Extract<PipelineEvent, { type: 'pipeline_moved' }>;
  let pauseNote: string | undefined; // set when a cap ends the moves: the pipeline pauses
  let heal: string | undefined, trip: string | undefined; // an auto-heal rule reruns the item into `heal` instead of escalating; `trip` says its per-item heal limit was reached, so the item stays escalated and the pipeline pauses

  if (m.resolve) {
    if (m.retry) return bad('retry and resolve cannot be combined');
    const byHand = m.resolve === 'done'; // no agent starts: no slot, goal room or cap is needed
    if (byHand && !m.note?.trim()) return bad(`resolve done needs note: say why item ${m.item} is done without a step agent`);
    if (it.state === 'skipped' && st.status !== 'running' && !byHand) return bad(`pipeline ${st.pid} is ${st.status}: resume it first, then rerun the skipped item ${m.item}`);
    if (it.state === 'skipped' && m.resolve === 'skip') return bad(`item ${m.item} is already skipped: resolve with retry or step:<name> to rerun it`);
    if (it.state === 'done') {
      if (m.resolve === 'skip' || byHand) return bad(`item ${m.item} is already done: resolve with retry or step:<name> and rerun: true to run it again`);
      if (!m.rerun) return bad(`item ${m.item} is done: pass rerun: true with resolve ${m.resolve} to run it again (the done count drops by 1)`);
      if (st.status !== 'running') return bad(`pipeline ${st.pid} is ${st.status}: resume it first, then rerun the done item ${m.item}`);
    }
    const line = queued(st, it); // in line at a serial step, no agent yet: skip takes it out of the line
    if (line && m.resolve !== 'skip') return bad(`item ${m.item} is in line at step ${it.step} and no agent has worked on it: resolve skip removes it from the line`);
    if (it.state !== 'escalated' && it.state !== 'skipped' && it.state !== 'done' && !line) return bad(`item ${m.item} is ${it.state}, not escalated or skipped: resolve answers an escalation, reruns a skipped item or (done) finishes either by hand`);
    let t: string;
    if (m.resolve === 'retry') t = it.step;
    else if (m.resolve === 'skip' || byHand) t = m.resolve;
    else { t = m.resolve.slice(5); if (!isStep(st, t)) return bad(`resolve: unknown step "${t}"; steps: ${Object.keys(st.spec.steps).join(', ')}`); }
    const starts = t !== 'skip' && t !== 'done'; // an agent step is entered
    const goalNow = st.spec.goal.done, others = Object.values(st.items).filter((i) => i !== it && i.state === 'in_flight').map((i) => i.item.id);
    if (t === 'done' && goalNow !== 'all' && st.counts.done + 1 >= goalNow && others.length) return bad(`resolve done would reach the goal of ${goalNow} and end the pipeline while ${others.join(', ')} ${others.length > 1 ? 'are' : 'is'} still in progress: wait until ${others.length > 1 ? 'they finish' : 'it finishes'}, or resolve skip`);
    if (starts && !isStep(st, t)) return bad(`resolve: step "${t}" is not in the spec any more; steps: ${Object.keys(st.spec.steps).join(', ')}`);
    const again = starts && (it.state === 'skipped' || it.state === 'done'); // a rerun
    if (again && !slotFree(st)) return bad(`no free pool slot for the rerun (${st.counts.inFlight} in progress, pool ${st.spec.pool})`);
    if (again && goalCovered(st)) return bad(`the goal of ${st.spec.goal.done} is covered by ${st.counts.done} done and ${st.counts.inFlight} in progress: no rerun`);
    // A resolve of an escalated item takes back the slot the item holds while escalated (heldSlots counts it), so it needs no free slot while the running items stay under the pool. At or above the pool it is the one start that would run past the cap (a pool lowered below the running items), so the hard cap refuses it and the caller queues it as a waiting rerun instead.
    if (starts && it.state === 'escalated' && !poolRoom(st)) return bad(`no free pool slot for the resolve (${st.counts.inFlight} in progress, pool ${st.spec.pool})${st.status !== 'running' ? ': the pipeline is paused, resume it first' : ''}`);
    const goal = st.spec.goal.done; // refill keeps done + in flight within the goal: a resolve must too, or the goal ends the pipeline with an agent still running
    if (starts && goal !== 'all' && st.counts.done + st.counts.inFlight >= goal) return bad(`the goal of ${goal} is covered by ${st.counts.done} done and ${st.counts.inFlight} in progress: resolve with skip, or retry after an item in progress ends without finishing`);
    const lineUp = starts && isSerial(st, t); // a serial step starts its agent at dispatch: no agent here, so no cap
    if (starts && isAgentStep(st, t) && !lineUp) { const hit = capHit(st); if (hit) return bad(hit); }
    ev = { ...base, to: t, verdict: 'resolve', attempt: starts ? 1 : 0, resolve: true, agent: lineUp ? undefined : m.nextAgent, ...(m.note && { note: m.note }), ...(again && { rerun: true as const }) };
  } else {
    if (it.state !== 'in_flight') return bad(`item ${m.item} is ${it.state}: no move allowed${it.state === 'escalated' ? ' except resolve' : ''}`);
    if (!m.retry && (!m.verdict || !VERDICTS.includes(m.verdict))) return bad(`verdict must be one of ${VERDICTS.join(', ')}`);
    if (queued(st, it)) return bad(`item ${m.item} is queued at step ${it.step}: no agent has worked on it yet`);
    if (it.agent && !m.agent) return bad(`agent is required: item ${m.item} is bound to agent ${it.agent}, pass it with the call`);
    if (it.agent && m.agent !== it.agent) return bad(`agent ${m.agent} is not bound to item ${m.item} (bound: ${it.agent})`);
    if (m.retry) {
      if (m.verdict) return bad('retry runs the step again: pass no verdict');
      if (st.spec.steps[it.step].kind !== 'agent') return bad(`step ${it.step} is not an agent step: nothing to run again`);
      const hit = capHit(st, 1, it.agent ? 1 : 0);
      if (hit) return bad(hit);
      ev = { ...base, to: it.step, verdict: 'retry', attempt: own(it.attempts, it.step) ?? 1, retry: true, agent: m.nextAgent, costUsd: m.costUsd };
    } else {
      if (st.spec.steps[it.step].kind === 'watch' && it.ref !== undefined) { // the arbiter names the external id it read the status of: a status of another id moves nothing
        if (!m.ref) return bad(`ref is required: item ${m.item} waits on external id ${JSON.stringify(it.ref)} (step ${it.step}), pass it with the call`);
        if (m.ref !== it.ref) return bad(`ref ${JSON.stringify(m.ref)} is not bound to item ${m.item} (bound: ${JSON.stringify(it.ref)})`);
      }
      const verdict = m.verdict as Verdict;
      const step = st.spec.steps[it.step];
      let to: string, note: string | undefined;
      if (step.kind === 'script') {
        // A script step routes by exit code first, then the classification (its printed VERDICT line, else the code itself), then `else`.
        const on = step.on;
        const t = (m.exit !== undefined ? own(on, String(m.exit)) : undefined) ?? own(on, verdict) ?? own(on, 'else');
        if (t === undefined) { to = 'escalate'; note = `step ${it.step} ${m.exit !== undefined ? `exit ${m.exit}` : m.signature ?? `verdict ${verdict}`}: no transition`; }
        else ({ to, note } = enter(st, it.attempts, t));
      } else {
        const t = own(step.on, verdict);
        ({ to, note } = enter(st, it.attempts, t ?? 'escalate'));
      }
      if (to === 'done' && m.holdDone) (to = 'escalate', note = m.holdDone);
      const selfEscalate = to === 'escalate'; // the step's own routing ends here (not a cap, which redirects later)
      const ownEsc = selfEscalate && !m.holdDone; // the step's own routing or used-up attempts: the only escalation an auto-heal rule answers (a cap redirect or a collect failure escalates whatever a rule says)

      const lineUp = isSerial(st, to) && to !== it.step; // entering another serial step: it queues, its agent comes at dispatch
      if (isAgentStep(st, to) && !lineUp) { const hit = capHit(st, m.reusable?.(to) && to !== it.step ? 0 : 1, it.agent ? 1 : 0); if (hit) (to = 'escalate', note = hit, pauseNote = st.status === 'running' ? `Paused at ${hit}` : undefined); } // an already paused pipeline keeps its own pause note
      // Auto-heal: an escalate.rules entry with to: step:<name> answers the step's own escalation server-side, no one is asked. The rerun is a resolve in disguise (attempts reset, the signature counts toward the item's per-signature heal limit), so the item never becomes an open escalation and no open_escalations cap touches it. At escalate.same_failure heals of the same item and signature the limit trips: the item escalates like any other and the pipeline pauses, and only a hand resume lifts that.
      if (ownEsc) {
        const hs = healStepOf(st.spec, m.signature);
        if (hs) {
          const hsig = sigOf(m.signature)!;
          if ((own(it.heals ?? {}, hsig) ?? 0) >= st.spec.escalate.same_failure) trip = st.status === 'running' ? `Paused after ${st.spec.escalate.same_failure} auto-heals of item ${m.item} failed the same way: ${hsig}` : undefined; // the item escalates either way; an already paused pipeline keeps its own pause note
          else {
            const lineUpH = isSerial(st, hs) && hs !== it.step; // the heal target obeys the same caps as a routed step target
            if (isAgentStep(st, hs) && !lineUpH) { const hit = capHit(st, m.reusable?.(hs) && hs !== it.step ? 0 : 1, it.agent ? 1 : 0); if (hit) (note = hit, pauseNote = st.status === 'running' ? `Paused at ${hit}` : undefined); else heal = hs; }
            else heal = hs;
          }
        }
      }
      const attempt = isStep(st, to) ? (own(it.attempts, to) ?? 0) + 1 : own(it.attempts, it.step) ?? 1;
      // A script step's own escalation reason names the log file of its output: an agent sent to look has evidence.
      if (selfEscalate && !heal && step.kind === 'script' && m.log) note = note ? `${note}; log: ${m.log}` : `log: ${m.log}`;
      if (heal) {
        const lineUpH = isSerial(st, heal) && heal !== it.step;
        ev = { ...base, to: heal, verdict, attempt: 1, resolve: true, heal: true, agent: isStep(st, heal) && !lineUpH ? m.nextAgent : undefined, ref: m.ref, report: m.report, signature: m.signature, costUsd: m.costUsd, ...(m.exit !== undefined && { exit: m.exit }) };
      } else ev = { ...base, to, verdict, attempt, agent: isStep(st, to) && !lineUp ? m.nextAgent : undefined, ref: m.ref, report: m.report, signature: m.signature, costUsd: m.costUsd, ...(m.exit !== undefined && { exit: m.exit }),
        note: to === 'escalate' ? note ?? `step ${it.step} verdict ${verdict}: no transition` : undefined };
    }
  }
  if (m.resolve) { ev.ref = m.ref; ev.report = m.report; ev.signature = m.signature; }
  const ref = ev.ref, cur = ev.rerun ? undefined : it.ref; // a rerun moves the item's ref to its previous runs
  if (ref !== undefined && ref !== cur) { // a new ref: never one of an earlier run of this item, and not one another item holds or held unless refReuse
    if ([...(it.prevRefs ?? []), ...(ev.rerun && it.ref !== undefined ? [it.ref] : [])].includes(ref)) return bad(`ref ${JSON.stringify(ref)} is a previous run of item ${m.item}; a rerun must report a new id`);
    const other = !m.refReuse && sigOf(ref) && Object.values(st.items).find((o) => o !== it && (o.ref === ref || o.prevRefs?.includes(ref)));
    if (other) return bad(`ref ${JSON.stringify(ref)} belongs to item ${other.item.id} of pipeline ${st.pid}; pass ref_reuse: true if both items really share it`);
  }
  const events: PipelineEvent[] = [ev];
  const escalations: string[] = [], notices: string[] = [];
  if (ev.to === 'escalate') escalations.push(`ESCALATE: ${m.item} ${it.step} ${ev.note}`);
  if (pauseNote) { events.push({ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note: pauseNote, at }) }
  if (trip) { // the auto-heal limit tripped: one pause with its own note, the same semantics as same_failure (a human resumes)
    events.push({ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note: trip, at });
    escalations.push(`ESCALATE: ${trip}; no new items until you resume`);
  }
  const next = apply(structuredClone(st), ev);
  const sig = sigOf(ev.signature), sigIds = sig ? own(next.signatures, sig) : undefined;
  if (!trip && sigIds && sig && sigIds.length === st.spec.escalate.same_failure && !(own(st.signatures, sig) ?? []).includes(m.item)) {
    const note = `Paused after ${sigIds.length} items failed the same way: ${sig}`;
    events.push({ type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note, at });
    escalations.push(`ESCALATE: ${note}; no new items until you resume`);
  }
  const b = budgetCheck(st, spendBefore, next.spendUsd, at);
  events.push(...b.events); escalations.push(...b.escalations); notices.push(...b.notices);
  const hsig = sigOf(m.signature);
  return { ok: true, events, to: ev.to, attempt: ev.attempt, escalations, notices, ...(heal && hsig && { healed: { sig: hsig, n: (own(it.heals ?? {}, hsig) ?? 0) + 1 } }) };
}

// ---- Items and refill ----
// The topic of an item's branch and file names: its title, else its id, else `item` (a title of letters outside a-z would otherwise give every item the same slug). A clash is resolved by branchOf.
const lower = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const itemSlug = (item: Item) => (lower(item.title).slice(0, 40).replace(/-$/, '') || lower(item.id).slice(0, 40).replace(/-$/, '') || 'item');
// `other` tells names the pipeline cannot see itself: branches of other pipelines of the workspace, integration branches and branches that already exist in git. A clash adds -2, -3, never a date.
export type BranchTaken = (branch: string) => boolean;
// Git cannot hold both `a` and `a/b` as branches: two names clash when they are equal or one lies below the other.
export const refClash = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
const MAX_BRANCH_TRIES = 1000;
// The suffix goes on the slug, wherever the template puts it, so `hatari/{{item.slug}}/work` can leave a parent branch `hatari/alpha` behind. Gives up after MAX_BRANCH_TRIES names instead of looping.
const branchOf = (st: PipelineState, item: Item, other?: BranchTaken): string | undefined => {
  const mine = Object.values(st.items).map((i) => i.branch), slug = itemSlug(item);
  for (let n = 1; n <= MAX_BRANCH_TRIES; n++) {
    const out = st.spec.branch.replaceAll('{{item.slug}}', n === 1 ? slug : `${slug}-${n}`);
    if (!mine.some((b) => refClash(b, out)) && !other?.(out)) return out;
  }
};

// Adds an item at the start step. Refuses an id this pipeline already has, so an intake agent cannot take an item twice. `o.whilePaused` (the panel's "add next from queue"): the item starts even while the pipeline is paused, and the pool counts what refill() counts (in flight, held serial slots, a running intake) instead of in flight alone.
export function addItem(st: PipelineState, item: Item, at: number, other?: BranchTaken, o: { whilePaused?: boolean } = {}): { ok: true; events: PipelineEvent[] } | { ok: false; error: string; branch?: true } {
  const r = itemSchema.safeParse(item);
  if (!r.success) return { ok: false, error: `item: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
  if (itemOf(st, item.id)) return { ok: false, error: `item "${item.id}" already exists in pipeline ${st.pid}` };
  if (o.whilePaused) {
    if (st.status === 'done' || st.status === 'stopped') return { ok: false, error: `pipeline ${st.pid} is ${st.status}: no new item` };
    if (!slotFree(st)) return { ok: false, error: `pool is full (${st.counts.inFlight + heldSlots(st) + (st.intake ? 1 : 0)} of ${st.spec.pool} slots taken)` };
  } else {
    if (st.status !== 'running') return { ok: false, error: `pipeline ${st.pid} is ${st.status}: no new item` };
    if (st.counts.inFlight + heldSlots(st) >= st.spec.pool) return { ok: false, error: `pool is full (${st.counts.inFlight + heldSlots(st)} of ${st.spec.pool})` };
  }
  const goal = st.spec.goal.done;
  if (goal !== 'all' && st.counts.done + st.counts.inFlight + (o.whilePaused ? heldSlots(st) : 0) >= goal) return { ok: false, error: `the goal of ${goal} is covered by ${st.counts.done} done and ${st.counts.inFlight} in progress` };
  const branch = branchOf(st, r.data, other);
  if (!branch) return { ok: false, branch: true, error: `no free branch name for item "${item.id}" after ${MAX_BRANCH_TRIES} tries (template ${st.spec.branch}): remove the branches that clash with it` };
  return { ok: true, events: [{ type: 'pipeline_item_added', pid: st.pid, item: r.data, branch, at }] };
}

// Puts an item the arbiter adds by hand in the queue. Refuses an invalid item, a known id and a pipeline that has ended; a paused pipeline takes it too: it waits in the queue and starts on resume. Pool room is not needed: refill() starts it when a slot is free. `position` is its place among the waiting items (0 or front: next; past the end: last).
export function queueItem(st: PipelineState, item: Item, at: number, position: number | 'front' | 'end' = 'end'): { ok: true; events: PipelineEvent[] } | { ok: false; error: string } {
  const r = itemSchema.safeParse(item);
  if (!r.success) return { ok: false, error: `item: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
  const pos = position === 'front' ? 0 : position === 'end' ? undefined : position;
  if (pos !== undefined && !(Number.isInteger(pos) && pos >= 0)) return { ok: false, error: `position must be front, end or an index of 0 or more, not ${JSON.stringify(position)}` };
  if (itemOf(st, item.id) || st.queue.some((q) => q.id === item.id)) return { ok: false, error: `item "${item.id}" already exists in pipeline ${st.pid}` };
  if (listItems(st.spec).some((l) => l.id === item.id)) return { ok: false, error: `item "${item.id}" is an item of the list source that has not started: it starts by itself (a removed one would come back), so add an item with another id` };
  if (st.status === 'done' || st.status === 'stopped') return { ok: false, error: `pipeline ${st.pid} is ${st.status}: no new item` };
  return { ok: true, events: [{ type: 'pipeline_item_queued', pid: st.pid, item: r.data, pos, at }] };
}

// A skipped item to rerun while the pool is full: it waits at the head of the pending items (before `queue` and the source) and settle() reruns it as soon as a slot frees. The pool limit is never exceeded. Refused for a pipeline that does not run, an item that is not skipped, an unknown step, and a goal that is covered already (the pipeline ends before the rerun could start).
export function queueRerun(st: PipelineState, item: string, resolve: string, at: number, o: { ref?: string; refReuse?: boolean } = {}): { ok: true; events: PipelineEvent[] } | { ok: false; error: string } {
  if (st.status !== 'running') return { ok: false, error: `pipeline ${st.pid} is ${st.status}: ${st.status === 'paused' ? 'resume it first, then rerun the skipped item' : 'a skipped item can be rerun only while the pipeline runs'}` };
  const it = itemOf(st, item);
  if (it?.state !== 'skipped' && it?.state !== 'done') return { ok: false, error: `item ${item} is not skipped or done` };
  if (resolve !== 'retry' && !(resolve.startsWith('step:') && isStep(st, resolve.slice(5)))) return { ok: false, error: `resolve: unknown step "${resolve.slice(5)}"; steps: ${Object.keys(st.spec.steps).join(', ')}` };
  if (resolve === 'retry' && !isStep(st, it.step)) return { ok: false, error: `item ${item} was skipped at step "${it.step}", which the spec does not have any more: use step:<name>; steps: ${Object.keys(st.spec.steps).join(', ')}` };
  if (goalCovered(st)) return { ok: false, error: `the goal of ${st.spec.goal.done} is covered by ${st.counts.done} done and ${st.counts.inFlight} in progress: no rerun` };
  if (o.ref !== undefined && [...(it.prevRefs ?? []), ...(it.ref !== undefined ? [it.ref] : [])].includes(o.ref)) return { ok: false, error: `ref ${JSON.stringify(o.ref)} is a previous run of item ${item}; a rerun must report a new id` };
  return { ok: true, events: [{ type: 'pipeline_rerun_queued', pid: st.pid, item, resolve: resolve as 'retry' | `step:${string}`, ...(o.ref !== undefined && { ref: o.ref }), ...(o.refReuse && { refReuse: true as const }), at }] };
}

// The ids that wait without an agent: waiting reruns, the queue, the items in line at serial steps.
const waitingIds = (st: PipelineState) => [...st.reruns.map((r) => r.item), ...st.queue.map((q) => q.id), ...Object.values(st.items).filter((i) => queued(st, i)).map((i) => i.item.id)];
// resolve skip on an item that waits and was never started: an item in `queue` leaves it (pipeline_item_unqueued), a waiting rerun is dropped and the item stays as it was (skipped or done). undefined when the item is neither (advance() handles the rest, also an item in line at a serial step). Works while the pipeline runs or is paused.
export function unqueue(st: PipelineState, item: string, at: number, note?: string): { ok: true; events: PipelineEvent[]; text: string } | { ok: false; error: string } | undefined {
  const inQueue = st.queue.some((q) => q.id === item), rerun = st.reruns.some((r) => r.item === item);
  if (!inQueue && !rerun) return undefined;
  if (st.status === 'done' || st.status === 'stopped') return { ok: false, error: `pipeline ${st.pid} is ${st.status}: nothing waits any more` };
  if (inQueue) return { ok: true, events: [{ type: 'pipeline_item_unqueued', pid: st.pid, item, ...(note && { note }), at }], text: `ok: item ${item} removed from the queue; it never started` };
  return { ok: true, events: [{ type: 'pipeline_rerun_dropped', pid: st.pid, item, note: note || 'removed by hand', at }], text: `ok: the waiting rerun of ${item} is dropped; the item stays ${itemOf(st, item)?.state ?? 'skipped'}` };
}

export type IntakeMove = { agent?: string; verdict?: Verdict; item?: Item; exhausted?: boolean; costUsd?: number };
export type IntakeResult = { ok: true; events: PipelineEvent[]; note: string; escalations: string[] } | { ok: false; error: string };

// The report of the intake agent of an agent source. verified with an item adds it (a repeated id or a full pool is refused and the intake agent stays bound, so the caller can answer partial); verified with `exhausted` says no items are left; partial ends the fetch so the next refill starts another; failed ends it and pauses the pipeline. Changes nothing itself: apply the events, then call refill().
export function intake(st: PipelineState, m: IntakeMove, at: number, other?: BranchTaken): IntakeResult {
  const r = intakeMove(st, m, at, other);
  if (!r.ok) return r;
  const next = r.events.reduce((s, e) => apply(s, e), structuredClone(st));
  if (next.status !== 'running') return r; // this move already paused it: its own note stands
  const b = budgetCheck(st, st.spendUsd, next.spendUsd, at);
  return { ...r, events: [...r.events, ...b.events], escalations: [...r.escalations, ...b.escalations] };
}
function intakeMove(st: PipelineState, m: IntakeMove, at: number, other?: BranchTaken): IntakeResult {
  const bad = (error: string): IntakeResult => ({ ok: false, error });
  if (st.spec.source.kind !== 'agent') return bad(`pipeline ${st.pid} has a ${st.spec.source.kind} source, which has no intake agent`);
  if (st.status === 'done' || st.status === 'stopped') return bad(`pipeline ${st.pid} is ${st.status}`);
  if (!st.intake) return bad(`pipeline ${st.pid} has no intake agent at work${st.sourceExhausted ? ': the source is exhausted' : ''}`);
  if (!m.agent) return bad(`agent is required: the intake agent is ${st.intake}, pass it with the call`);
  if (m.agent !== st.intake) return bad(`agent ${m.agent} is not the intake agent of pipeline ${st.pid} (${st.intake})`);
  if (!m.verdict || !VERDICTS.includes(m.verdict)) return bad(`verdict must be one of ${VERDICTS.join(', ')}`);
  const end: PipelineEvent = { type: 'pipeline_source', pid: st.pid, costUsd: m.costUsd, at };
  if (m.verdict !== 'verified') {
    if (m.item || m.exhausted) return bad(`verdict ${m.verdict} takes no item and no exhausted: use verified`);
    if (m.verdict === 'partial') return { ok: true, events: [end], note: 'fetch ended without an item: another starts when the pool has room', escalations: [] };
    const why = 'the intake agent failed, so no item can be fetched';
    return { ok: true, events: [end, { type: 'pipeline_stopped', pid: st.pid, reason: 'paused', note: `Paused after ${why}`, at }], note: why, escalations: [`ESCALATE: ${why}; resume the pipeline to try again`] };
  }
  if (!!m.item === !!m.exhausted) return bad('verified needs exactly one of new_item or exhausted: true');
  if (m.exhausted) return { ok: true, events: [{ ...end, exhausted: true }], note: 'the source is exhausted: the pipeline ends when its items in progress are done', escalations: [] };
  if (st.status !== 'running') return { ok: true, events: [end], note: `pipeline ${st.pid} is ${st.status}: the item was not taken and is fetched again after a resume`, escalations: [] };
  const r = st.queue.some((q) => q.id === (m.item as Item).id) ? { ok: false as const, error: `item "${(m.item as Item).id}" already exists in pipeline ${st.pid} (waiting in the queue)` } : addItem(st, m.item as Item, at, other);
  if (!r.ok) return bad(`${r.error}. The intake agent is still waiting: answer verdict partial to drop this fetch, or verified with another new_item`);
  return { ok: true, events: [end, ...r.events], note: `item ${(m.item as Item).id} added`, escalations: [] };
}

export type RefillResult = { events: PipelineEvent[]; intake: boolean };

// Fills free pool slots from a list or counter source and ends the pipeline when its goal is reached. `intake` is true when an agent source should now fetch one item (the caller spawns the intake agent and adds its item with addItem). Nothing is added unless the pipeline runs, the pool has room, the goal is not covered by done and in-flight items, and open escalations are below their cap.
// An escalated item still holds its slot: at a serial step it keeps its place at the head of the line while the step works the items behind it, and anywhere else its slot waits for the resolve, so a retry reuses it and only a skip releases it.
export const heldSlots = (st: PipelineState) => Object.values(st.items).filter((i) => i.state === 'escalated').length;
// Whether one more item may enter the pool now: the same count refill() uses (in flight, held slots, and the slot an agent source's intake at work keeps for the item it fetches).
export const slotFree = (st: PipelineState) => st.counts.inFlight + heldSlots(st) + (st.intake ? 1 : 0) < st.spec.pool;
// The hard cap every start of an item goes through, whatever freed the way: fewer items may run (be in flight) than the pool allows. Every path that adds an item already implies it (refill, addItem and a rerun all need a free slot against a stricter count); a resolve of an escalated item is the one move that starts work without a free slot, so it passes here too: at or above the cap (a pool lowered below the running items) the resolve waits as a rerun instead, never above the cap. Pure conversion of the item's own held slot below the cap stays immediate.
export const poolRoom = (st: PipelineState) => st.counts.inFlight < st.spec.pool;
const goalCovered = (st: PipelineState) => { const goal = st.spec.goal.done; return goal !== 'all' && st.counts.done + st.counts.inFlight + heldSlots(st) >= goal; };

export function refill(st: PipelineState, at: number, other?: BranchTaken, reusable?: (step: string, item: string) => boolean): RefillResult {
  const events: PipelineEvent[] = [];
  if (st.status !== 'running') return { events, intake: false };
  const s = structuredClone(st), goal = s.spec.goal.done;
  const stop = (reason: 'goal' | 'exhausted') => { const ev: PipelineEvent = { type: 'pipeline_stopped', pid: s.pid, reason, at }; events.push(ev); apply(s, ev); };
  // An escalated item still holds its slot: at a serial step the step works the items behind it, and the pool stays taken until the item is resolved.
  const held = () => heldSlots(s);
  const room = () => s.counts.inFlight + held() < s.spec.pool && (goal === 'all' || s.counts.done + s.counts.inFlight + held() < goal) && s.counts.escalated < s.spec.escalate.open_escalations;
  for (;;) {
    if (goal !== 'all' && s.counts.done >= goal) { stop('goal'); break; }
    if (s.sourceExhausted && !s.queue.length && !s.reruns?.length && s.counts.inFlight === 0 && s.counts.escalated === 0) { stop(goal === 'all' || s.counts.done >= goal ? 'goal' : 'exhausted'); break; }
    const queuedItem = s.queue[0];
    if ((s.sourceExhausted || s.intake) && !queuedItem || !room()) break; // an intake agent at work already holds the next fetch
    if (queuedItem && s.intake && (s.counts.inFlight + held() + 1 >= s.spec.pool || (goal !== 'all' && s.counts.done + s.counts.inFlight + held() + 1 >= goal))) break; // and its pool and goal slot: a queued item never takes them
    const src = s.spec.source;
    let n = s.counts.n + 1;
    while (src.kind === 'counter' && (itemOf(s, `${s.pid}-${n}`) || s.queue.some((q) => q.id === `${s.pid}-${n}`))) n++; // a hand-added id like cnt-3 is taken: the counter goes on past it
    const item: Item | undefined = queuedItem ?? (src.kind === 'list' ? nextListItem(s) : src.kind === 'counter' ? { id: `${s.pid}-${n}`, title: (src.title ?? `${s.pid} {{n}}`).replaceAll('{{n}}', String(n)) } : undefined);
    const serial = isSerial(s, s.spec.start), reuse = !serial && !!item && !!reusable?.(s.spec.start, item.id), script = !serial && !reuse && s.spec.steps[s.spec.start]?.kind === 'script', hit = capHit(s, reuse || serial || script ? 0 : 1); // a parked agent takes the item, a serial start step queues it, a script start step starts no agent: no cap counts it
    if (hit) { const ev: PipelineEvent = { type: 'pipeline_stopped', pid: s.pid, reason: 'paused', note: `Paused at ${hit}`, at }; events.push(ev); apply(s, ev); break; }
    if (!item) return { events, intake: true };
    const r = addItem(s, item, at, other);
    if (!r.ok && r.branch) { const ev: PipelineEvent = { type: 'pipeline_stopped', pid: s.pid, reason: 'paused', note: `Paused after a failed start: ${r.error}`, at }; events.push(ev); apply(s, ev); break; }
    if (!r.ok) break; // refused (the id is started, or the pool or goal changed): never retry the same entry in a loop
    for (const ev of r.events) { events.push(ev); apply(s, ev); }
    if (reuse) s.spawned--; // the copy counted a start the real binding will not make
  }
  return { events, intake: false };
}

// ---- Pool autoscale ----
// The verdict of a metric collector, the same words its metrics carry: ok, warn or bad.
export type MetricVerdict = 'ok' | 'warn' | 'bad';
// One scale decision of a pool_autoscale tick, pure. `calls` holds one entry per entry of the section's metrics, in order: the verdict of the collector (undefined: missing, not allowed here or stale), `poll` when the collector exists but its poll does not answer ('stale' or 'failed'), and the id, label and value of its rows. `a` is the effective autoscale object (effectiveAutoscale: the spec section, overridden key by key by the workspace entry), so the deltas are the effective onShrink/onGrow. Every entry decides by the value of the row whose id or label matches its actionRow (grow = ok, hold = warn, shrink = bad): a row that is missing goes to `rowMiss` (the wiring pauses the pipeline, rows are only knowable at runtime, never at start), a value other than the three words goes to `rowBad` and the tick holds the pool. Worst wins (bad > warn > ok), and a missing one counts as warn: grow raises the pool by onGrow up to the section's max, shrink lowers it by onShrink, hold keeps it. An onShrink of 0 makes a shrink tick a hold with the shrink reason, the same event shape as any hold. Every decision clamps the pool into the section's [min, max]: below min it rises to min at once, above max it falls to max at once. `pool` is undefined when the pool stays or the tick failed; `missing` names the collectors that were not read. `reason` says per entry what kept the tick from growing (the named row, its value, or the missing or stale collector), for the wiring's log line and hold note; it is undefined when every read row says grow, even at the max.
export function autoscaleStep(pool: number, a: EffectiveAutoscale, calls: { name: string; verdict?: MetricVerdict; poll?: 'stale' | 'failed'; rows?: { id: string; label: string; value: unknown }[] }[]): { pool?: number; missing: string[]; rowMiss: string[]; rowBad: string[]; reason?: string } {
  const missing: string[] = [], rowMiss: string[] = [], rowBad: string[] = [], why: string[] = [];
  const verdicts = calls.map((c, i) => {
    if (!c.verdict) { missing.push(c.name); why.push(`collector ${c.name} is ${c.poll === 'failed' ? 'failing to poll' : c.poll === 'stale' ? 'stale' : 'missing or stale'}`); return undefined as MetricVerdict | undefined; } // a missing or stale collector has no rows to read either: the existing hold-with-note behavior covers it
    const actionRow = a.metrics[i]!.actionRow;
    const row = c.rows?.find((r) => r.id === actionRow || r.label === actionRow);
    if (!row) { rowMiss.push(`${c.name} has no row ${JSON.stringify(actionRow)}`); why.push(rowMiss.at(-1)!); return undefined; } // a spec that names a row the collector does not print is broken: the tick fails loud, it never falls back to anything
    if (row.value === 'grow') return 'ok' as const;
    if (row.value === 'hold') { why.push(`collector ${c.name} row ${JSON.stringify(actionRow)} says hold`); return 'warn' as const; }
    if (row.value === 'shrink') { why.push(`collector ${c.name} row ${JSON.stringify(actionRow)} says shrink`); return 'bad' as const; }
    rowBad.push(`collector ${c.name} row ${JSON.stringify(actionRow)} holds ${JSON.stringify(row.value)}, not grow, hold or shrink`);
    why.push(rowBad.at(-1)!);
    return undefined; // a broken row value holds the tick, it never falls back to anything
  });
  const reason = why.join('; ') || undefined;
  if (rowMiss.length || rowBad.length) return { missing, rowMiss, rowBad, reason }; // the wiring pauses on rowMiss, holds with a note on rowBad: no pool event either way
  const worst = verdicts.reduce((w, v) => (v === 'bad' || w === 'bad' ? 'bad' : v === 'warn' || w === 'warn' ? 'warn' : w ?? v), undefined as MetricVerdict | undefined) ?? 'warn';
  if (worst === 'bad') {
    const cut = Math.max(a.min, Math.min(a.max, pool - a.onShrink)); // -N on shrink, clamped: at or below min (or N=0) the pool stays, a hold with the shrink reason
    return { ...(cut !== pool && { pool: cut }), missing, rowMiss, rowBad, reason };
  }
  const want = worst === 'ok' && pool < a.max ? pool + a.onGrow : pool;
  const clamped = Math.max(a.min, Math.min(a.max, want)); // the bounds hold whatever happened to the pool: below min it rises at once, above max it falls at once
  return { ...(clamped !== pool && { pool: clamped }), missing, rowMiss, rowBad, ...(reason && (worst === 'warn' || clamped === pool) && { reason }) }; // the reason rides along whenever the tick does not grow, at the max too
}

// ---- Pipeline panels ----
// Each pipeline is a panel of its own (`pipeline:<pid>`), shown beside Jobs. A watched external id stays a row of the jobs panel with `parent` set to its item's key (the source name starts with `@`, so no runner source can have it); the jobs panel hides such rows and the item's line in the pipeline panel shows the run instead.
export const PIPELINE_SOURCE = '@pipelines';
export const itemKey = (pid: string, item: string) => `${PIPELINE_SOURCE}:${pid}/${item}`;
export const panelId = (pid: string) => `pipeline:${pid}`;
const PANEL_ACTIVE = () => Math.max(50, maxPool()), PANEL_ENDED = 5; // in-flight or escalated items shown per pipeline, and how many ended pipelines keep their panel (the last ones started); the finished list is never capped
const httpLink = (l?: string) => (l && l.length <= 500 && !/[\u0000- \u007f]/.test(l) && /^https?:\/\/\S/i.test(l) ? l : undefined);

export type PanelItem = {
  id: string; title: string; ticket?: string; state: 'running' | 'escalated' | 'done' | 'skipped' | 'stopped'; step: string; stepName?: string; attempt?: number; max?: number;
  link?: string; agent?: string; queued?: true; reason?: string; escTo?: Spec['escalate']['to']; cut?: boolean; healed?: number; run?: { source: string; ref: string; row?: PanelRow }; // run: the external id a watch step waits on, with the live row the pipeline's own polls hold; escTo: an escalated item's own route (an escalate.rules match may differ from escalateTo); healed: how many auto-heals the item has taken (an escalate.rules step rule), shown beside the attempt
  startedAt?: string; // the wall-clock start of the item's current step, while it runs and while it waits in a serial line (the moment it entered the line): an agent or script row paints its live duration from it, a queued row its "in line" wait, the way a watch row counts from its run's own start
  checks?: { name: string; source: string; ref: string; row?: PanelRow }[]; // the checks active for this item now: the id each asks `source` for, with the live row of the pipeline's own polls
};
// The live display fields of one polled row (a watched run or a check), as the pipeline panel joins them into its payload: the pipeline polls its rows itself, so they are in no jobs payload.
export type PanelRow = { state: string; stale?: string; error?: string; detail?: string; step?: string; progress?: { done: number; total?: number }; costUsd?: number; fields?: Record<string, unknown>; startedAt?: string; finishedAt?: string; link?: string; srcLabel?: string; watchLabel?: string };
// The row lookup the wiring injects: `run` for the ref an item waits on, `check` for one item and check. Structural: the jobs instances' rows fit without an import.
export type PanelRows = { run(source: string, id: string): PanelRow | undefined; check(source: string, id: string, parent: string, name: string): PanelRow | undefined };
// The payload projection of a live row: only what the panel and the dialog read, absent fields left out so an unchanged row keeps the panel signature stable.
const rowOf = (r?: PanelRow): PanelRow | undefined => r && {
  state: r.state,
  ...(r.stale !== undefined && { stale: r.stale }),
  ...(r.error !== undefined && { error: r.error }),
  ...(r.detail !== undefined && { detail: r.detail }),
  ...(r.step !== undefined && { step: r.step }),
  ...(r.progress !== undefined && { progress: r.progress }),
  ...(r.costUsd !== undefined && { costUsd: r.costUsd }),
  ...(r.fields !== undefined && { fields: r.fields }),
  ...(r.startedAt !== undefined && { startedAt: r.startedAt }),
  ...(r.finishedAt !== undefined && { finishedAt: r.finishedAt }),
  ...(r.link !== undefined && { link: r.link }),
  ...(r.srcLabel !== undefined && { srcLabel: r.srcLabel }),
  ...(r.watchLabel !== undefined && { watchLabel: r.watchLabel }),
};
export type PipelinePanel = {
  pid: string; status: PipelineState['status']; note?: string; pool: number; poolMax: number; /* pool: ended pipelines show the last value */ goal: number | 'all'; done: number; skipped: number; queued: number; queuedNext: string[]; total?: number; inFlight: number; retrying: number; escalated: number; // total and queued: a list source knows its items in advance; any source shows them while an @add item waits; queuedNext: the first ids that wait to start, in start order
  items: PanelItem[]; finished: PanelItem[]; finishedCount: number; escalateTo: Spec['escalate']['to']; // the pipeline's default route; an escalated item's own escTo decides its action buttons (an escalate.rules match)
  queueIds?: string[]; // the hand-added items waiting in st.queue, in order; only while the pipeline has not ended (rendering is the Pipelines dialog)
  queueAll?: { id: string; title?: string }[]; // every item that waits to start, goal-capped like `queued`, with its title so the dialog's queue rows read like its item rows: the queue section of the Pipelines dialog (queueIds misses the unstarted list items)
  flow?: { name: string; at: number; kind: Step['kind']; on: [string, string][]; onExhausted: string; checks: string[] }[]; // the spec's steps in flow order from start, each with how many items sit at it now: the Pipelines dialog's step tabs take the name and the count, its SPEC tab renders one block per step - the kind, every transition of the routing map and the checks that cover it
  autoscale?: 'active' | 'suspended'; // only a spec with a pool_autoscale section: who owns the pool now (a manual set suspends autoscale until the panel hands it back)
  specAutoscale?: { every: number; min: number; max: number; metrics: { name: string; actionRow: string }[] }; // the spec's own pool_autoscale config: the SPEC tab's read-only view and the spec side of the override diff (onShrink/onGrow join when the scale rule lands)
  specVersion?: { started: number; current: number }; // only when the run started with an older spec format version than Jarvis writes now
  columns?: { key: string; label: string; check: string; field: string }[]; // the spec's check columns in order; only while the pipeline has not ended. field: state | detail | step | progress | costUsd | fields.<key>
};
export type PipelineView = { panelId: string; title: string; data: PipelinePanel; badge?: { text: string; level: 'active' | 'warn' } };

// The counts of the panel, one place for the header and the group of finished items. `total` is every item of a list source (added or still queued; never below the items known, which an id removed or renamed by a reload leaves in the state); other sources do not know it. `queuedNext` holds the first three ids that wait to start, in start order (hand-added queue first, then the unstarted list items), capped by the goal like `queued`.
export function panelCounts(st: PipelineState): Pick<PipelinePanel, 'done' | 'skipped' | 'queued' | 'queueAll' | 'queuedNext' | 'total'> {
  const c = st.counts, goal = st.spec.goal.done, list = st.spec.source.kind === 'list', ended = st.status === 'done' || st.status === 'stopped'; // an ended pipeline starts nothing more; a numeric goal also caps what can still start
  const ids = new Set(list ? listItems(st.spec).map((it) => it.id) : []), hand = ended ? 0 : st.queue.filter((q) => !ids.has(q.id)).length; // items added by hand wait in st.queue (an id of the list is already counted as a list item)
  const total = list ? Math.max(ids.size + Object.keys(st.items).filter((id) => !ids.has(id)).length, Object.keys(st.items).length) + hand : hand ? hand + Object.keys(st.items).length : undefined;
  const waiting = [...(ended ? [] : st.queue.filter((q) => !ids.has(q.id))), ...(list && !ended ? listItems(st.spec).filter((it) => !itemOf(st, it.id)) : [])]; // the queue and the list together: refill() takes the queue first
  const queued = total === undefined || ended ? 0 : Math.min(waiting.length, goal === 'all' ? Infinity : Math.max(0, goal - c.done - c.inFlight)); // the goal caps both
  return { done: c.done, skipped: c.skipped, queued, queueAll: waiting.slice(0, queued).map((i) => i.title ? { id: i.id, title: i.title } : { id: i.id }), queuedNext: ended ? [] : waiting.slice(0, Math.min(3, queued)).map((i) => i.id), ...(total !== undefined && { total }) };
}

// The panels of the pipelines: only the last PANEL_ENDED ended pipelines keep theirs (nothing else would ever take it away). `interrupted` tells an agent that a server restart cut off. Pure.
// The spec's steps in flow order from start (following every on move, each target once): the step tabs
// and the SPEC view of the Pipelines dialog. `at` counts the items at the step now; `kind`, `on` and
// `onExhausted` carry the step's routing in full (the SPEC view renders every transition inside the
// block, so any pipeline shape shows its whole graph) and `checks` names the checks that cover it.
function flowOf(st: PipelineState): NonNullable<PipelinePanel['flow']> {
  const seen: string[] = [];
  const walk = (n: string | undefined) => { if (!n || !own(st.spec.steps, n) || seen.includes(n)) return; seen.push(n); for (const t of [...Object.values(st.spec.steps[n].on), st.spec.steps[n].on_exhausted]) walk(t); };
  walk(st.spec.start);
  return seen.map((name) => {
    const s = st.spec.steps[name]!;
    return { name, at: Object.values(st.items).filter((i) => (i.state === 'in_flight' || i.state === 'escalated') && i.step === name).length, kind: s.kind, on: Object.entries(s.on), onExhausted: s.on_exhausted, checks: Object.entries(st.spec.checks ?? {}).filter(([, c]) => !c.steps || c.steps.includes(name)).map(([n]) => n) };
  });
}
// The checks that apply to an item now (its step is covered and its id is known), with the id each asks for and the live row of its polls.
const activeChecks = (st: PipelineState, i: ItemState, rows?: PanelRows) => Object.entries(st.spec.checks ?? {}).flatMap(([name, c]) => {
  const ref = checkId(c.id, { item: i.item, pid: st.pid, ref: i.ref });
  if (!ref || (c.steps && !c.steps.includes(i.step))) return [];
  const row = rows ? rowOf(rows.check(c.source, ref, itemKey(st.pid, i.item.id), name)) : undefined;
  return [{ name, source: c.source, ref, ...(row && { row }) }];
});
export function panelViews(states: Iterable<PipelineState>, interrupted: (agentId: string) => boolean = () => false, rows?: PanelRows): PipelineView[] {
  const list = [...states], dropped = new Set(list.filter((s) => s.status === 'done' || s.status === 'stopped').slice(0, -PANEL_ENDED));
  return list.filter((st) => !dropped.has(st)).map((st) => {
    const ended = st.status === 'done' || st.status === 'stopped', c = st.counts;
    const all = Object.values(st.items).sort((a, b) => a.seq - b.seq);
    const line = (i: ItemState): PanelItem => {
      const fin = i.state === 'done' || i.state === 'skipped', step = own(st.spec.steps, i.step), watch = step?.kind === 'watch';
      const cut = !ended && i.state === 'in_flight' && !!i.agent && interrupted(i.agent);
      const checks = !ended && (i.state === 'in_flight' || i.state === 'escalated') ? activeChecks(st, i, rows) : [];
      const wait = !ended && queued(st, i);
      const n = own(i.attempts, i.step) ?? 1, { id, title } = i.item;
      const healed = Object.values(i.heals ?? {}).reduce((a, b) => a + b, 0); // auto-heals so far, all signatures: the per-signature counts guard, the sum shows
      const live = !ended && i.state === 'in_flight' && watch && i.ref !== undefined && step.status_source ? { source: step.status_source, ref: i.ref, ...(rows && { row: rowOf(rows.run(step.status_source, i.ref)) }) } : undefined;
      return {
        id, title, ...((i.item.ticket || httpLink(i.item.link)) && { ticket: i.item.ticket || id }), // the title shows raw, never rewritten and never read for a ticket; the ticket is the explicit item field, else the link rule: an item with an http(s) link shows its id
        state: ended && !fin ? 'stopped' : i.state === 'in_flight' ? 'running' : i.state,
        step: fin ? i.state : watch ? `Waiting on ${step.status_source}` : wait ? `In line for ${i.step}` : i.step,
        ...((watch || wait) && { stepName: i.step }), // the raw step behind the wait/watch wording: the Pipelines dialog's step tabs group by it
        ...(!fin && !wait && n > 1 && { attempt: n, max: stepMax(st, i.step) }), // only a retry carries it
        ...(healed > 0 && { healed }),
        ...(wait && { queued: true as const }),
        ...(httpLink(i.item.link) && { link: i.item.link }),
        ...(i.state === 'in_flight' && i.agent && !ended && { agent: i.agent }),
        ...(!ended && !fin && i.state === 'in_flight' && i.stepAt !== undefined && { startedAt: new Date(i.stepAt).toISOString() }), // queued too: a row in line at a serial step counts its wait from the moment it entered the line
        ...(live && { run: live }),
        ...(i.state === 'escalated' && !ended && { reason: i.reason ?? 'no reason given', ...(i.escTo && { escTo: i.escTo }) }),
        ...(cut && { cut }),
        ...(checks.length && { checks }),
      };
    };
    const items = all.filter((i) => i.state === 'in_flight' || i.state === 'escalated').sort((a, b) => +(!ended && b.state === 'escalated') - +(!ended && a.state === 'escalated') || a.seq - b.seq).slice(0, PANEL_ACTIVE()).map(line);
    const finished = st.finished.map((id) => st.items[id]).filter(Boolean).reverse().map(line); // the full list, never a window: the Skipped and Done accordions show everything
    const retries = all.filter((i) => retrying(st, i)).length;
    const open = !ended && c.escalated > 0 ? c.escalated : 0;
    const data: PipelinePanel = { pid: st.pid, status: st.status, ...(st.status === 'paused' && st.pauseNote && { note: st.pauseNote }), pool: st.spec.pool, poolMax: maxPool(), goal: st.spec.goal.done, escalateTo: st.spec.escalate.to, ...panelCounts(st), ...(!ended && { queueIds: st.queue.map((q) => q.id) }), flow: flowOf(st), ...(st.spec.pool_autoscale && { autoscale: st.autoscale ?? 'active', specAutoscale: { every: st.spec.pool_autoscale.every, min: st.spec.pool_autoscale.min, max: st.spec.pool_autoscale.max, metrics: st.spec.pool_autoscale.metrics } }), inFlight: ended ? 0 : c.inFlight, retrying: ended ? 0 : retries, escalated: open, items, finished, finishedCount: st.finished.length, ...(st.startedVersion < formats().spec.current && { specVersion: { started: st.startedVersion, current: formats().spec.current } }), ...(!ended && st.spec.checks && { columns: Object.entries(st.spec.checks).flatMap(([check, c]) => c.columns.map((col) => ({ key: col.key, label: col.label, check, field: col.field }))) }) };
    const badge = open ? { text: `◐${open}`, level: 'warn' as const } : !ended && c.inFlight > 0 ? { text: `▶${c.inFlight}`, level: 'active' as const } : undefined;
    return { panelId: panelId(st.pid), title: st.pid, data, ...(badge && { badge }) };
  });
}

// ---- Status text ----
const cell = (t: string) => t.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');

// What the server would start now if the pipeline ran, in start order: the steps of settle() on a copy (waiting reruns while a slot is free, then refill(): the queue, then the source; then the dispatch of the serial steps). Pure: starts nothing. `agent`: a new agent starts for it (a parked agent may take it instead, which this does not simulate).
export type Launch = { kind: 'rerun' | 'queued' | 'source' | 'dispatch' | 'intake'; item?: string; step: string; agent: boolean };
export function launchPlan(st: PipelineState, at = 0): Launch[] {
  if (st.status === 'done' || st.status === 'stopped') return [];
  const s = structuredClone(st), out: Launch[] = [], take = (evs: PipelineEvent[]) => { for (const e of evs) apply(s, e); };
  if (s.status === 'paused') take([{ type: 'pipeline_stopped', pid: s.pid, reason: 'resumed', at }]);
  for (let h = s.reruns[0]; h && s.status === 'running' && slotFree(s); h = s.reruns[0]) {
    const r = advance(s, { item: h.item, resolve: h.resolve, rerun: true }, at);
    if (!r.ok) { s.reruns = s.reruns.slice(1); continue; } // settle() drops a rerun that cannot start
    take(r.events);
    out.push({ kind: 'rerun', item: h.item, step: r.to, agent: isAgentStep(s, r.to) && !isSerial(s, r.to) });
  }
  const queuedIds = new Set(s.queue.map((q) => q.id)), r = refill(s, at);
  for (const e of r.events) { take([e]); if (e.type === 'pipeline_item_added') out.push({ kind: queuedIds.has(e.item.id) ? 'queued' : 'source', item: e.item.id, step: s.spec.start, agent: isAgentStep(s, s.spec.start) && !isSerial(s, s.spec.start) }); }
  if (r.intake && s.status === 'running' && !s.intake) out.push({ kind: 'intake', step: s.spec.start, agent: true });
  for (const { item, step } of dispatchPlan(s)) {
    if (capHit(s)) break; // dispatch pauses at a cap
    take([{ type: 'pipeline_dispatched', pid: s.pid, item, step, agent: `plan:${item}`, at }]);
    const e = out.find((x) => x.item === item);
    if (e) e.agent = true; else out.push({ kind: 'dispatch', item, step, agent: true });
  }
  return out;
}
// The waiting block of the status: everything that waits, in the order it would start (reruns, the queue, the lines of serial steps, the unstarted list items), then what a resume (paused) or the server now (running) starts. Empty for a pipeline that ended or when nothing waits.
function waitingLines(st: PipelineState): string[] {
  if (st.status === 'done' || st.status === 'stopped') return [];
  const w = [
    ...st.reruns.map((r) => `rerun ${cell(r.item)} (${r.resolve})`),
    ...st.queue.map((q) => `queued ${cell(q.id)} (@add)`),
    ...Object.keys(st.spec.steps).filter((s) => isSerial(st, s)).flatMap((s) => queueOf(st, s).filter((i) => queued(st, i)).map((i) => `in line for step ${s}: ${cell(i.item.id)}`)),
    ...listItems(st.spec).filter((it) => !itemOf(st, it.id) && !st.queue.some((q) => q.id === it.id)).map((it) => `source: ${cell(it.id)}`),
  ];
  const plan = launchPlan(st);
  if (!w.length && !plan.length) return [];
  const lines = w.length ? ['waiting, in start order:', ...w.slice(0, MAX_ROWS).map((l, i) => `${i + 1}. ${l}`), ...(w.length > MAX_ROWS ? [`+ ${w.length - MAX_ROWS} more`] : [])] : [];
  const list = plan.map((p) => (p.kind === 'intake' ? 'the intake agent (next item)' : `${cell(p.item ?? '')} (step ${p.step})`)).join(', '), n = plan.filter((p) => p.agent).length;
  const what = plan.length ? `${list}; ${n} new agent${n === 1 ? '' : 's'}` : 'nothing';
  if (st.status === 'paused') lines.push(`resume would start: ${what}`);
  else if (plan.length) lines.push(`next to start now: ${what}`);
  return lines;
}

// The status table (pipeline_status): a progress line and one table row per item in flight or escalated, then the last finished ones. Deterministic, no LLM.
export function renderStatus(st: PipelineState): string {
  const c = st.counts, limit = st.spec.budget_usd;
  const all = Object.values(st.items).sort((a, b) => a.seq - b.seq);
  const retries = all.filter((i) => retrying(st, i)).length;
  const pool = `, pool ${st.spec.pool}${st.spec.pool_autoscale ? st.autoscale === 'suspended' ? ' (auto suspended)' : ' (auto)' : ''}`; // the effective value, the only pool number anywhere; (auto) says autoscale owns it
  const mark = (st.status === 'running' ? '' : ` [${st.pauseNote?.startsWith('Paused') ? st.pauseNote : `${st.status}${st.pauseNote ? `: ${st.pauseNote}` : ''}`}]`) + (st.startedVersion < formats().spec.current ? ` [spec v${st.startedVersion}, outdated]` : ''); // a note that already says "Paused ..." names who or what paused: no "paused:" in front of it
  const head = `${st.spec.pipeline === st.pid ? st.pid : `${st.pid} (${st.spec.pipeline})`}${mark}: done ${c.done} of ${st.spec.goal.done}, in progress ${c.inFlight}, retrying ${retries}, escalated ${c.escalated}${pool}${st.queue.length ? `, queued ${st.queue.length}` : ''}${st.reruns?.length && (st.status === 'running' || st.status === 'paused') ? `, rerun waiting ${st.reruns.length}` : ''}${st.spec.source.kind === 'agent' ? (st.sourceExhausted ? ', no more items' : st.intake ? ', fetching the next item' : '') : ''} · $${fmt(st.spendUsd)}${limit ? ` of $${fmt(limit)}` : ''}`;
  const active = all.filter((i) => i.state === 'in_flight' || i.state === 'escalated'), shown = active.slice(0, MAX_ROWS);
  const fin = st.finished.slice(st.finished.length - Math.min(FINISHED_ROWS, MAX_ROWS - shown.length)).reverse().map((id) => st.items[id]);
  const link = (i: ItemState) => (i.state === 'done' && i.reason ? `by hand: ${cell(i.reason)}` : i.lastReport ? `\`${cell(i.lastReport)}\`` : cell(i.item.link ?? ''));
  const row = (i: ItemState) => {
    const max = stepMax(st, i.step), n = own(i.attempts, i.step) ?? 1;
    const state = (i.state === 'in_flight' ? (queued(st, i) ? 'in line' : n >= 2 ? 'retrying' : 'running') : i.state === 'done' || i.state === 'skipped' ? i.state : 'escalated') + (i.rerunCount ? `, rerun ${i.rerunCount}` : '') + (Object.values(i.heals ?? {}).some((x) => x > 0) ? `, healed ${Object.values(i.heals ?? {}).reduce((a, b) => a + b, 0)}` : ''); // auto-heals of the item, all signatures
    const attempt = i.state === 'done' || i.state === 'skipped' ? String(n) : `${n}/${max}`;
    const prev = i.prevRefs?.length ? `prev: ${cell(i.prevRefs.join(', '))}` : '';
    return `| ${cell(i.item.id)} | ${i.state === 'done' ? 'done' : i.state === 'skipped' ? 'skipped' : cell(i.step)} | ${attempt} | ${state} | ${[link(i), prev].filter(Boolean).join(' ')} |`;
  };
  const lines = [head, '| item | step | attempt | state | link |', '|---|---|---|---|---|', ...[...shown, ...fin].map(row)];
  if (active.length > shown.length) lines.push(`+ ${active.length - shown.length} more in progress`);
  if (st.finished.length > fin.length) lines.push(`+ ${st.finished.length - fin.length} more done`);
  lines.push(...waitingLines(st));
  return lines.join('\n');
}

// One line for the arbiter's reset seed: counts and where to look, for a pipeline that still works. '' for a finished one.
export function seedLine(st: PipelineState): string {
  if (st.status === 'done' || st.status === 'stopped') return '';
  const c = st.counts, retries = Object.values(st.items).filter((i) => retrying(st, i)).length;
  return `Pipeline ${st.pid} (${st.status}): ${c.done} of ${st.spec.goal.done} done, ${c.inFlight} in progress, ${retries} retrying, ${c.escalated} escalated. Call pipeline_status("${st.pid}") before acting; report lines marked [pipeline] need pipeline_advance.`;
}

export const STALL_MS = 6 * 3600_000;
// True when items are in flight and none has reached done for 6 hours. A notice only: nothing pauses.
export const stalled = (st: PipelineState, now: number) => (st.status === 'running' || st.status === 'paused') && st.counts.inFlight > 0 && now - st.progressAt >= STALL_MS;
