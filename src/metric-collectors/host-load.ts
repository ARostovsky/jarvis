// host_load: the one tool every agent gets to pace itself against the load of the host. It reads the hub's cached
// poll of the machine-wide collector named "host-metrics" and nothing else: no thresholds of its own, no os-based
// fallback numbers, no run. Without a good sample there is no signal, and agents work unpaced (see the pacing rule
// in the prompts).
import { existsSync } from 'node:fs';
import { STALE_AFTER, worstState, type MetricCollectorsHub } from './metric-collectors.ts';
import { globalRunOf } from './metric-collector-settings.ts';
import type { Registry } from '../runners/runner-sources.ts';
import type { MetricManifest } from './metric-collector-manifest.ts';

export const HOST_LOAD_COLLECTOR = 'host-metrics';
export type HostLoadStatus = 'ok' | 'missing' | 'unapproved' | 'disabled' | 'stale';
export type HostLoad = { verdict: 'ok' | 'hold' | 'bad' | null; values: Record<string, number> | null; ageS: number | null; status: HostLoadStatus };

// One compact answer from the hub's memory. `unapproved` also covers a folder that changed since approval (both need
// the user's approval again); `disabled` is the Runs choice Nowhere; `stale` is a poll that has run but given no good
// sample within the hub's window. No sample because nobody polls the collector (no workspace allows it, or its first
// poll has not finished yet) is `missing`, the silent branch: nothing is wrong with the metric.
export function hostLoad(registry: Registry<MetricManifest>, hub: MetricCollectorsHub, now: () => number = Date.now): HostLoad {
  const none = (status: HostLoadStatus): HostLoad => ({ verdict: null, values: null, ageS: null, status });
  if (!existsSync(registry.folderOf(HOST_LOAD_COLLECTOR))) return none('missing');
  const i = registry.info(HOST_LOAD_COLLECTOR);
  if (i.state !== 'approved') return none('unapproved');
  if (globalRunOf(HOST_LOAD_COLLECTOR) === 'nowhere') return none('disabled');
  const last = hub.last(HOST_LOAD_COLLECTOR);
  if (!last) return none(hub.polled(HOST_LOAD_COLLECTOR) ? 'stale' : 'missing');
  if (now() - last.at > STALE_AFTER * last.pollS * 1000) return none('stale');
  const values: Record<string, number> = {};
  for (const m of last.metrics) if (typeof m.value === 'number') values[m.id] = m.value;
  const worst = worstState(last.metrics);
  return { verdict: worst === 'bad' ? 'bad' : worst === 'warn' ? 'hold' : 'ok', values, ageS: Math.round((now() - last.at) / 1000), status: 'ok' };
}
