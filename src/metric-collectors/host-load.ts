// host_load: the one tool every agent gets to pace itself against the load of the host. It reads the hub's cached
// poll of the machine-wide collector named "host-metrics" first. When the collector has nothing usable (missing,
// unapproved or disabled; stale stays the collector's silence as before) a built-in last-resort probe reads node
// itself, os.loadavg() and os.cpus(): no subprocess, no files, and the answer carries status "fallback" so nobody
// mistakes the probe for collector data (see the pacing rule in the prompts).
import { existsSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { STALE_AFTER, worstState, type MetricCollectorsHub } from './metric-collectors.ts';
import { globalRunOf } from './metric-collector-settings.ts';
import type { Registry } from '../runners/runner-sources.ts';
import type { MetricManifest } from './metric-collector-manifest.ts';

export const HOST_LOAD_COLLECTOR = 'host-metrics';
export type HostLoadStatus = 'ok' | 'missing' | 'unapproved' | 'disabled' | 'stale' | 'fallback';
export type HostLoad = { verdict: 'ok' | 'hold' | 'bad' | null; values: Record<string, number> | null; ageS: number | null; status: HostLoadStatus };
export type HostProbe = () => { load1: number; load5: number; load15: number; cores: number };

// The probe's verdict scales the 1-min load by the core count exactly like the collector's load_pct, against the
// shipped host-metrics thresholds (templates/metric-collector/host-metrics/manifest.json): warn at 125, bad at 200,
// no hysteresis because the probe keeps no state.
const LOAD_WARN_PCT = 125;
const LOAD_BAD_PCT = 200;

const nodeProbe: HostProbe = () => {
  const [load1, load5, load15] = loadavg();
  return { load1, load5, load15, cores: Math.max(1, cpus().length) };
};

// The built-in answer behind status "fallback": live load numbers plus the load verdict alone (the probe sees no
// RAM, disk, swap or GPU). `ageS` is 0 because the read is live, not a cached poll.
export function fallbackHostLoad(probe: HostProbe = nodeProbe): HostLoad {
  const { load1, load5, load15, cores } = probe();
  const coresN = Math.max(1, Math.round(cores));
  const loadPct = (load1 / coresN) * 100;
  const round2 = (v: number) => Math.round(v * 100) / 100;
  return {
    verdict: loadPct >= LOAD_BAD_PCT ? 'bad' : loadPct >= LOAD_WARN_PCT ? 'hold' : 'ok',
    values: { load1: round2(load1), load5: round2(load5), load15: round2(load15), cores: coresN, core_load: Math.round(loadPct * 10) / 10 },
    ageS: 0,
    status: 'fallback',
  };
}

// One compact answer from the hub's memory. `unapproved` also covers a folder that changed since approval (both need
// the user's approval again); `disabled` is the Runs choice Nowhere; `stale` is a poll that has run but given no good
// sample within the hub's window. No sample because nobody polls the collector (no workspace allows it, or its first
// poll has not finished yet) is `missing`, the silent branch: nothing is wrong with the metric. Those three silent
// branches fall back to the probe; a probe that itself fails (no os.loadavg, e.g. Windows) keeps the collector's status.
export function hostLoad(registry: Registry<MetricManifest>, hub: MetricCollectorsHub, now: () => number = Date.now, probe: HostProbe = nodeProbe): HostLoad {
  const none = (status: HostLoadStatus): HostLoad => ({ verdict: null, values: null, ageS: null, status });
  const probed = (status: HostLoadStatus): HostLoad => { try { return fallbackHostLoad(probe); } catch { return none(status); } };
  if (!existsSync(registry.folderOf(HOST_LOAD_COLLECTOR))) return probed('missing');
  const i = registry.info(HOST_LOAD_COLLECTOR);
  if (i.state !== 'approved') return probed('unapproved');
  if (globalRunOf(HOST_LOAD_COLLECTOR) === 'nowhere') return probed('disabled');
  const last = hub.last(HOST_LOAD_COLLECTOR);
  if (!last) return hub.polled(HOST_LOAD_COLLECTOR) ? none('stale') : probed('missing');
  if (now() - last.at > STALE_AFTER * last.pollS * 1000) return none('stale');
  const values: Record<string, number> = {};
  for (const m of last.metrics) if (typeof m.value === 'number') values[m.id] = m.value;
  const worst = worstState(last.metrics);
  return { verdict: worst === 'bad' ? 'bad' : worst === 'warn' ? 'hold' : 'ok', values, ageS: Math.round((now() - last.at) / 1000), status: 'ok' };
}
