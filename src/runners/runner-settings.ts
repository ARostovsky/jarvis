// Settings the user changes in the Runners dialog, kept outside the manifest and outside runners.json: `$DATA/runner-settings.json` holds the queue tick override of each runner type (server-wide).
// Precedence of a queue tick: this override, then `queues.<type>.tickS` in runners.json, then the manifest, then `defaults.queueTickS`. The tick of one runner (pollS) lives in its row, not here.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { propertyFits, fieldMessage } from './runner-schema.ts';
import { runnerQueue, type RunnerQueue } from './runner-queue.ts';
import { dataFolder, getRunnersConfig, queueTickS } from './runners-config.ts';

const FILE = 'runner-settings.json';
const NAME = 'runner settings';
type Settings = { queueTickS: Record<string, number> };
let cache: { path: string; s: Settings } | undefined;
const applied = new WeakSet<RunnerQueue>();

const path = () => join(dataFolder(), FILE);
function read(): Settings {
  const p = path();
  if (cache?.path === p) return cache.s;
  const s: Settings = { queueTickS: {} };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    for (const [k, v] of Object.entries<any>(raw?.queueTickS ?? {})) if (typeof v === 'number' && !queueTickProblem(v)) s.queueTickS[k] = v; // a hand-edited bad value is ignored
  } catch { /* no file or not JSON: no overrides */ }
  cache = { path: p, s };
  return s;
}
function write(s: Settings) {
  const p = path(), tmp = `${p}.${process.pid}.tmp`;
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, p);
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

// Stores (or with null removes) the override and applies it to the queue at once. The value must be valid: see queueTickProblem.
export function setQueueTickOverride(type: string, v: number | null, queue: RunnerQueue = runnerQueue()) {
  const s = read(), next: Settings = { queueTickS: { ...s.queueTickS } };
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
