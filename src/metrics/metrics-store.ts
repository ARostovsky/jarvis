// The sample log of one workspace: one JSON line per good poll in workspaces/<ws>/metrics-samples.jsonl.
// Not the event log: it is pruned by rewriting, which the event log (the source of truth) never is. The metrics sink is the only writer.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Metric, Value } from './metrics-output.ts';

export const RETENTION_MS = 24 * 3600 * 1000;
export const PRUNE_EVERY_MS = 3600 * 1000;
export type Sample = { type: 'metrics_sample'; at: number; source: string; v: Record<string, Value> };

// All metrics of one poll, hidden ones too; text values are stored so the latest survives a restart.
export const toSample = (source: string, at: number, metrics: Metric[]): Sample => ({ type: 'metrics_sample', at, source, v: Object.fromEntries(metrics.map((m) => [m.id, m.value])) });

const parse = (line: string): Sample | undefined => {
  try {
    const s = JSON.parse(line);
    return s && s.type === 'metrics_sample' && Number.isFinite(s.at) && typeof s.source === 'string' && s.v && typeof s.v === 'object' && !Array.isArray(s.v) ? (s as Sample) : undefined;
  } catch { return undefined; } // a torn last line after a crash
};

export function appendSample(file: string, s: Sample) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(s) + '\n');
}

// Samples in file order; a line that is not a sample (torn, junk) is skipped. A missing or unreadable file is no samples.
export function readSamples(file: string): Sample[] {
  try { return parseLines(readFileSync(file, 'utf8')).samples; } catch { return []; }
}
const parseLines = (text: string) => {
  const lines = text.split('\n').filter(Boolean), samples = lines.map(parse).filter((s): s is Sample => !!s);
  return { samples, junk: lines.length - samples.length };
};

// Removes the samples older than `cutoff` by writing a temp file and renaming it over the log. The old file stays until the rename, so a crash or a failed write loses nothing.
// Returns the samples kept, or undefined when nothing needed removing or the rewrite failed (the file is then as it was).
export function pruneFile(file: string, cutoff: number): Sample[] | undefined {
  let all: Sample[], junk: number;
  try { ({ samples: all, junk } = parseLines(readFileSync(file, 'utf8'))); } catch { return undefined; }
  const kept = all.filter((s) => s.at >= cutoff);
  if (kept.length === all.length && !junk) return undefined;
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, kept.map((s) => JSON.stringify(s) + '\n').join(''));
    renameSync(tmp, file);
    return kept;
  } catch {
    try { rmSync(tmp, { force: true }); } catch {}
    return undefined;
  }
}

// The history of one metric as [at, value] pairs of the numeric samples, oldest first; a null, text or absent value leaves a gap.
export function series(samples: Sample[], source: string, id: string): [number, number][] {
  const out: [number, number][] = [];
  for (const s of samples) if (s.source === source) { const v = s.v[id]; if (typeof v === 'number') out.push([s.at, v]); }
  return out;
}
// The newest sample of a source.
export const latest = (samples: Sample[], source: string): Sample | undefined => samples.reduce<Sample | undefined>((a, s) => (s.source === source && (!a || s.at >= a.at) ? s : a), undefined);
