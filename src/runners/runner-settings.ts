// Settings the user changes in the Runners dialog, kept outside the manifest and outside runners.json: `$DATA/runner-settings.json` holds per runner source the queue tick override (server-wide), the poll period override, the log retention and the global enabled flag ("Disabled everywhere").
// Precedence of a queue tick: this override, then `queues.<type>.tickS` in runners.json, then the manifest, then `defaults.queueTickS`. Precedence of a poll period: the row's own override, then this override, then the manifest. The tick of one runner (its row `pollSOverride`) lives in the row, not here.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { propertyFits, fieldMessage } from './runner-schema.ts';
import { runnerQueue, type RunnerQueue } from './runner-queue.ts';
import { dataFolder, getRunnersConfig, queueTickS } from './runners-config.ts';

const FILE = 'runner-settings.json';
const NAME = 'runner settings';
export const KEEP_LOGS = [10, 50, 200] as const;
type Settings = { queueTickS: Record<string, number>; pollS: Record<string, number>; keepLogs: Record<string, number>; globalEnabled: Record<string, false> };
let cache: { path: string; s: Settings } | undefined;
const applied = new WeakSet<RunnerQueue>();

const path = () => join(dataFolder(), FILE);
function read(): Settings {
  const p = path();
  if (cache?.path === p) return cache.s;
  const s: Settings = { queueTickS: {}, pollS: {}, keepLogs: {}, globalEnabled: {} };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    for (const [k, v] of Object.entries<any>(raw?.queueTickS ?? {})) if (typeof v === 'number' && !queueTickProblem(v)) s.queueTickS[k] = v; // a hand-edited bad value is ignored
    for (const [k, v] of Object.entries<any>(raw?.pollS ?? {})) if (typeof v === 'number' && !pollSProblem(v)) s.pollS[k] = v;
    for (const [k, v] of Object.entries<any>(raw?.keepLogs ?? {})) if ((KEEP_LOGS as readonly number[]).includes(v)) s.keepLogs[k] = v;
    for (const [k, v] of Object.entries<any>(raw?.globalEnabled ?? {})) if (v === false) s.globalEnabled[k] = false; // only `false` is stored: `true` removes the key
  } catch { /* no file or not JSON: no overrides */ }
  cache = { path: p, s };
  return s;
}
function write(s: Settings) {
  const p = path(), tmp = `${p}.${process.pid}.tmp`;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(s) as (keyof Settings)[]) if (Object.keys(s[k]).length) out[k] = s[k]; // an empty map is left out, so an old file keeps its shape
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
  renameSync(tmp, p);
}
// Stores (or with null removes) one key of one runner source and updates the cache. The value must be valid: the caller (or the setter above) checked it.
function setKey<K extends Exclude<keyof Settings, 'queueTickS'>>(k: K, name: string, v: Settings[K][string] | null) {
  const s = read(), next: Settings = { queueTickS: { ...s.queueTickS }, pollS: { ...s.pollS }, keepLogs: { ...s.keepLogs }, globalEnabled: { ...s.globalEnabled } };
  if (v === null) delete next[k][name];
  else next[k][name] = v;
  write(next);
  cache = { path: path(), s: next };
}

// A plain message when `v` is not a valid queue tick (schema 1 property queueTickS), else undefined.
export const queueTickProblem = (v: unknown): string | undefined =>
  typeof v === 'number' && propertyFits('manifest', ['queueTickS'], v) ? undefined : fieldMessage('manifest', NAME, ['queueTickS'], `is ${JSON.stringify(v) ?? 'missing'}`);
// A plain message when `v` is not a valid tick of one runner: schema 1 property pollS, within limits.minPollS and limits.maxPollS of runners.json.
export function pollSProblem(v: unknown): string | undefined {
  const { minPollS, maxPollS } = getRunnersConfig().limits;
  if (typeof v === 'number' && propertyFits('manifest', ['pollS'], v) && (v as number) >= minPollS && (v as number) <= maxPollS) return undefined;
  return fieldMessage('manifest', NAME, ['pollS'], `is ${JSON.stringify(v) ?? 'missing'}`, `a number of seconds from ${minPollS} to ${maxPollS}`);
}

export const queueTickOverride = (type: string): number | undefined => read().queueTickS[type];
// The queue tick of a type in seconds as the queue uses it: override, config, manifest.
export const effectiveQueueTickS = (type: string, manifestTickS: number): number => queueTickOverride(type) ?? queueTickS(type, manifestTickS);

// The poll period override of a runner source (the "Poll every" field), shared by every workspace.
export const pollSOverrideOf = (name: string): number | undefined => read().pollS[name];
// Stores (or with null removes) the poll period override. The value must be valid: see pollSProblem.
export function setPollSOverride(name: string, v: number | null) {
  if (v !== null) { const p = pollSProblem(v); if (p) throw new Error(p); }
  setKey('pollS', name, v);
}
// How many runs of a runner source keep their log: 10, 50 (the default) or 200. read() drops any other stored value.
export const keepLogsOf = (name: string): 10 | 50 | 200 => (read().keepLogs[name] ?? 50) as 10 | 50 | 200;
export function setKeepLogs(name: string, v: 10 | 50 | 200 | null) {
  if (v !== null && !(KEEP_LOGS as readonly number[]).includes(v)) throw new Error(`runner settings: keepLogs is ${JSON.stringify(v)}. Allowed: 10, 50 or 200 runs, or null.`);
  setKey('keepLogs', name, v);
}
// False only: while it is false the runner source does not run or start in any workspace, whatever the workspaces enable. The workspace lists are kept unchanged.
export const globalEnabledOf = (name: string): boolean => read().globalEnabled[name] !== false;
export function setGlobalEnabled(name: string, on: boolean) {
  if (typeof on !== 'boolean') throw new Error(`runner settings: globalEnabled is ${JSON.stringify(on)}. Allowed: true or false.`);
  setKey('globalEnabled', name, on ? null : false);
}

// Stores (or with null removes) the override and applies it to the queue at once. The value must be valid: see queueTickProblem.
export function setQueueTickOverride(type: string, v: number | null, queue: RunnerQueue = runnerQueue()) {
  const s = read(), next: Settings = { queueTickS: { ...s.queueTickS }, pollS: { ...s.pollS }, keepLogs: { ...s.keepLogs }, globalEnabled: { ...s.globalEnabled } };
  if (v === null) delete next.queueTickS[type]; else next.queueTickS[type] = v;
  write(next);
  cache = { path: path(), s: next };
  queue.setTick(type, v ?? undefined);
}
// Applies the stored overrides to a queue once (the server-wide queue at start).
export function applyRunnerSettings(queue: RunnerQueue = runnerQueue()) {
  if (applied.has(queue)) return;
  applied.add(queue);
  for (const [type, v] of Object.entries(read().queueTickS)) queue.setTick(type, v);
}
