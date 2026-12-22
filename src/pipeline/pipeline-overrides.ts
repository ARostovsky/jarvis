// The per-workspace autoscale override layer: `pipeline-overrides.json` in the workspace data folder (where events.jsonl lives), one entry per spec name, so a restart with a new pid keeps the overrides and two workspaces sharing a spec stay independent. The UI and the arbiter write this file, never the spec yaml. The effective value rule lives in one place, effectiveAutoscale(): the spec value, overridden key by key by the workspace entry. Written on change only, tmp+rename; a missing or junk file reads as no overrides, junk fields of an entry read as absent.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { maxPool, type Spec } from './pipeline.ts';

// One metrics entry, the same shape as the spec's: the collector and the row that decides.
export type OverrideMetrics = { name: string; actionRow: string };
export type PipelineOverride = { every?: number; min?: number; max?: number; onShrink?: number; onGrow?: number; metrics?: OverrideMetrics[] };
export type PipelineOverrides = Record<string, PipelineOverride>;

export const overridesFile = (wsDir: string) => join(wsDir, 'pipeline-overrides.json');

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
// The bound of one numeric field, the same numbers the spec schema allows. tickEvery is the alias of every (the tick-every): both store `every`.
const inBounds: Record<'every' | 'min' | 'max' | 'onShrink' | 'onGrow', (n: number) => boolean> = {
  every: (n) => n >= 60 && n <= 86_400,
  min: (n) => n >= 1 && n <= maxPool(),
  max: (n) => n >= 1 && n <= maxPool(),
  onShrink: (n) => n >= 0,
  onGrow: (n) => n >= 0,
};
// A number the layer stores: a whole number inside its bound, else undefined (junk falls back to the spec value).
const num = (k: keyof typeof inBounds, v: unknown): number | undefined => {
  if (typeof v !== 'number' || !Number.isInteger(v) || !inBounds[k](v)) return undefined;
  return v;
};
const normMetrics = (v: unknown): OverrideMetrics[] | undefined => {
  if (!Array.isArray(v) || !v.length) return undefined;
  const out = v.map(obj).flatMap((e): OverrideMetrics[] => {
    const name = typeof e.name === 'string' && e.name.length >= 1 && e.name.length <= 40 ? e.name : undefined;
    const actionRow = typeof e.actionRow === 'string' && e.actionRow.length >= 1 && e.actionRow.length <= 120 ? e.actionRow : undefined;
    return name && actionRow ? [{ name, actionRow }] : [];
  });
  return out.length ? out.slice(0, 10) : undefined;
};

// Any JSON, from a client or a hand-edited file, reads as a clean entry: junk fields fall back to absent, key order fixed so two entries compare as strings. `tickEvery` is read as the alias of `every`.
export function normOverride(raw: unknown): PipelineOverride {
  const o = obj(raw), out: PipelineOverride = {};
  const every = num('every', o.every) ?? num('every', o.tickEvery);
  const min = num('min', o.min), max = num('max', o.max), onShrink = num('onShrink', o.onShrink), onGrow = num('onGrow', o.onGrow), metrics = normMetrics(o.metrics);
  if (every !== undefined) out.every = every;
  if (min !== undefined) out.min = min;
  if (max !== undefined) out.max = max;
  if (onShrink !== undefined) out.onShrink = onShrink;
  if (onGrow !== undefined) out.onGrow = onGrow;
  if (metrics !== undefined) out.metrics = metrics;
  return out;
}

// Reads the file of one workspace, cached per path (only this module writes, so the cache stays valid; a restart re-reads). A missing or junk file is no overrides.
const cache = new Map<string, PipelineOverrides>();
export function readOverrides(file: string): PipelineOverrides {
  const hit = cache.get(file);
  if (hit) return hit;
  let all: PipelineOverrides = {};
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const e = normOverride(v);
      if (Object.keys(e).length) all[k] = e; // an entry with no fields is no override
    }
  } catch { /* no file or not JSON: no overrides */ }
  cache.set(file, all);
  return all;
}
function writeOverrides(file: string, all: PipelineOverrides): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`); renameSync(tmp, file); }
  catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
  cache.set(file, all);
}
// Merges a patch into the entry of one spec and writes only when the stored state differs. An entry that ends up empty is removed. Refuses a min above the max or a max below the min, counting the spec's value when the entry overrides only one side, so the stored entry is untouched (the same refusal the spec parse takes). Returns the new entry, undefined when it is gone.
export function writeOverride(file: string, name: string, patch: PipelineOverride, spec?: Spec['pool_autoscale']): PipelineOverride | undefined {
  const all = { ...readOverrides(file) }, next = normOverride({ ...all[name], ...patch });
  const eff = effectiveAutoscale(spec, next); // the merged entry against the spec's values: a single-sided min or max must fit the other side's effective value
  if (next.min !== undefined && next.min > eff.max) throw new Error(`min ${next.min} is above max ${eff.max}`);
  if (next.max !== undefined && next.max < eff.min) throw new Error(`max ${next.max} is below min ${eff.min}`);
  if (Object.keys(next).length) all[name] = next;
  else delete all[name];
  if (JSON.stringify(all) !== JSON.stringify(readOverrides(file))) writeOverrides(file, all);
  return Object.keys(next).length ? next : undefined;
}
// Clears the whole entry of one spec (all fields at once). Returns whether one was stored.
export function revertOverride(file: string, name: string): boolean {
  const all = { ...readOverrides(file) };
  if (!Object.hasOwn(all, name)) return false;
  delete all[name];
  writeOverrides(file, all);
  return true;
}

// The validation of a manage payload, the same bounds the spec schema allows. Throws one error naming the bound; the stored entry is untouched (the caller has not written yet). `tickEvery` is accepted as the alias of `every`.
export function parseOverridePatch(b: Record<string, unknown>): PipelineOverride {
  const patch: PipelineOverride = {};
  const int = (k: 'every' | 'min' | 'max' | 'onShrink' | 'onGrow', given: string, v: unknown, bound: string): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || !inBounds[k](v)) throw new Error(`${given} ${bound}`);
    return v;
  };
  const everyKey = b.every !== undefined ? 'every' : b.tickEvery !== undefined ? 'tickEvery' : undefined;
  if (everyKey) patch.every = int('every', everyKey, b[everyKey], 'must be a whole number of seconds from 60 to 86400');
  if (b.min !== undefined) patch.min = int('min', 'min', b.min, `must be a whole number from 1 to ${maxPool()}`);
  if (b.max !== undefined) patch.max = int('max', 'max', b.max, `must be a whole number from 1 to ${maxPool()}`);
  if (b.onShrink !== undefined) patch.onShrink = int('onShrink', 'onShrink', b.onShrink, 'must be a whole number of 0 or more');
  if (b.onGrow !== undefined) patch.onGrow = int('onGrow', 'onGrow', b.onGrow, 'must be a whole number of 0 or more');
  if (b.metrics !== undefined) {
    const v = b.metrics;
    if (!Array.isArray(v) || !v.length || v.length > 10) throw new Error('metrics must be a list of 1 to 10 entries, each {name, actionRow}');
    const seen = new Set<string>();
    patch.metrics = v.map((e) => {
      const o = obj(e);
      if (typeof o.name !== 'string' || !o.name || o.name.length > 40) throw new Error('metrics name must be a string of 1 to 40 chars');
      if (typeof o.actionRow !== 'string' || !o.actionRow || o.actionRow.length > 120) throw new Error(`metrics actionRow of ${JSON.stringify(o.name)} must be a string of 1 to 120 chars`);
      const key = `${o.name}\0${o.actionRow}`;
      if (seen.has(key)) throw new Error(`metrics names ${JSON.stringify(o.name)} with actionRow ${JSON.stringify(o.actionRow)} twice: one collector may appear twice only with two different actionRows`);
      seen.add(key);
      return { name: o.name, actionRow: o.actionRow };
    });
  }
  if (!Object.keys(patch).length) {
    if (b.pool !== undefined || b.auto !== undefined) throw new Error('pool and auto keep the /api/pipelines/<pid>/pool route: pass every (or tickEvery), min, max, onShrink, onGrow or metrics');
    throw new Error('nothing to manage: pass every (or tickEvery), min, max, onShrink, onGrow, metrics, or revert: true');
  }
  return patch;
}

// The routing of the arbiter tool `pipeline_pool`: its args split into the pool move, the auto hand-back and the manage body, which takes the same parseOverridePatch validation the HTTP route takes (bounds and messages shared). The pool value is checked here too, before any write, so a bad pool cannot leave half a call stored. revert goes alone; an empty call names every option.
export function poolToolArgs(a: Record<string, unknown>): { pool?: unknown; auto?: true; manage?: Record<string, unknown> } {
  const manage: Record<string, unknown> = {};
  for (const k of ['every', 'tickEvery', 'min', 'max', 'onShrink', 'onGrow'] as const) if (a[k] !== undefined) manage[k] = a[k];
  if (a.revert !== undefined) {
    if (a.revert !== true || Object.keys(manage).length || a.pool !== undefined || a.auto !== undefined) throw new Error('revert goes alone: pass only the pid and revert: true');
    manage.revert = true;
  }
  const out: { pool?: unknown; auto?: true; manage?: Record<string, unknown> } = {};
  if (Object.keys(manage).length) out.manage = manage;
  if (a.pool !== undefined) {
    if (typeof a.pool !== 'number' || !Number.isInteger(a.pool) || a.pool < 1 || a.pool > maxPool()) throw new Error(`pool must be a whole number from 1 to ${maxPool()}`); // before any write: a bad pool must not leave the manage half of the call stored
    out.pool = a.pool;
  }
  if (a.auto !== undefined) {
    if (a.auto !== true) throw new Error('auto must be true: it hands the pool back to autoscale');
    out.auto = true;
  }
  if (!out.manage && out.pool === undefined && out.auto === undefined) throw new Error('nothing to change: pass pool, auto: true, every (or tickEvery), min, max, onShrink, onGrow, or revert: true');
  return out;
}

// The effective autoscale values, the one place the rule lives: the spec's section, overridden key by key by the workspace entry (a key absent from the entry keeps the spec value, a spec section absent leaves only defaults). onShrink and onGrow default to 1; the spec's optional on_shrink/on_grow fields are the defaults the entry beats.
export type EffectiveAutoscale = { every: number; min: number; max: number; onShrink: number; onGrow: number; metrics: OverrideMetrics[] };
export function effectiveAutoscale(a: Spec['pool_autoscale'], o?: PipelineOverride): EffectiveAutoscale {
  const s = obj(a) as { every?: number; min?: number; max?: number; on_shrink?: number; on_grow?: number; metrics?: OverrideMetrics[] };
  const val = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isInteger(v) ? v : d);
  return {
    every: val(o?.every ?? s.every, 300),
    min: val(o?.min ?? s.min, 1),
    max: val(o?.max ?? s.max, maxPool()),
    onShrink: val(o?.onShrink ?? s.on_shrink, 1),
    onGrow: val(o?.onGrow ?? s.on_grow, 1),
    metrics: (o?.metrics ?? s.metrics) as OverrideMetrics[],
  };
}
