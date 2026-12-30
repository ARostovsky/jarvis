// The sample log: one JSON line per good poll in one shared metric-collector-samples.jsonl in the data dir (all workspaces use it).
// Not the event log: it is pruned by rewriting, which the event log (the source of truth) never is. The metric collectors sink is the only writer.
import { appendFileSync, mkdirSync, openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Metric, Value } from './metric-collector-output.ts';
import { retentionMs } from './metric-collectors-config.ts';

// The default history window; the runtime reads limits.retentionHours from metric-collectors.json (tests assert against this constant).
export const RETENTION_MS = 24 * 3600 * 1000;
export const PRUNE_EVERY_MS = 3600 * 1000;
export type Sample = { type: 'metrics_sample'; at: number; source: string; v: Record<string, Value>; m?: Record<string, Omit<Metric, 'id' | 'value'>> };

// All metrics of one poll, hidden ones too; text values are stored so the latest survives a restart.
// `m` keeps the per-metric metadata (label, default, always, ...) of the poll, so a restart restores it before the first poll.
export const toSample = (source: string, at: number, metrics: Metric[]): Sample => {
  const v: Sample['v'] = {}, m: Sample['m'] = {};
  for (const x of metrics) { const { id, value, ...rest } = x; v[id] = value; m[id] = rest; }
  return { type: 'metrics_sample', at, source, v, m };
};

const parse = (line: string): Sample | undefined => {
  try {
    const s = JSON.parse(line);
    return s && s.type === 'metrics_sample' && Number.isFinite(s.at) && typeof s.source === 'string' && s.v && typeof s.v === 'object' && !Array.isArray(s.v)
      && (s.m === undefined || (typeof s.m === 'object' && !Array.isArray(s.m))) ? (s as Sample) : undefined;
  } catch { return undefined; } // a torn last line after a crash
};

export function appendSample(file: string, s: Sample) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(s) + '\n');
}

// A crash can leave a last line with no newline; the next append would merge into it. End such a file with a newline before appending.
export function terminateLog(file: string) {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, b = Buffer.alloc(1);
    if (size && readSync(fd, b, 0, 1, size - 1) && b[0] !== 10) appendFileSync(file, '\n');
  } catch {} finally { if (fd !== undefined) closeSync(fd); }
}

// Samples in file order; a line that is not a sample (torn, junk) is skipped. A missing or unreadable file is no samples.
// Async: the log can grow past 100 MB, and a sync read of it stalled the event loop for seconds.
export async function readSamples(file: string): Promise<Sample[]> {
  try { return (await parseLines(await readFile(file, 'utf8'))).samples; } catch { return []; }
}
// Parses in chunks of about 5000 lines, yielding to the event loop between chunks: one JSON.parse pass over a 100 MB log is hundreds of milliseconds, too long for one stretch.
const CHUNK = 5000;
async function parseLines(text: string): Promise<{ samples: Sample[]; junk: number }> {
  const lines = text.split('\n').filter(Boolean), samples: Sample[] = [];
  for (let i = 0; i < lines.length; i += CHUNK) {
    for (let j = i; j < Math.min(i + CHUNK, lines.length); j++) { const s = parse(lines[j]); if (s) samples.push(s); }
    if (i + CHUNK < lines.length) await new Promise((r) => setImmediate(r));
  }
  return { samples, junk: lines.length - samples.length };
}

// Removes the samples older than `cutoff` by writing a temp file and renaming it over the log. The old file stays until the rename, so a crash or a failed write loses nothing.
// Returns the samples kept, or undefined when nothing needed removing or the rewrite failed (the file is then as it was).
export async function pruneFile(file: string, cutoff: number): Promise<Sample[] | undefined> {
  let all: Sample[], junk: number;
  try { ({ samples: all, junk } = await parseLines(await readFile(file, 'utf8'))); } catch { return undefined; }
  const kept = all.filter((s) => s.at >= cutoff);
  if (kept.length === all.length && !junk) return undefined;
  const tmp = `${file}.tmp`;
  try {
    await writeFile(tmp, kept.map((s) => JSON.stringify(s) + '\n').join(''));
    await rename(tmp, file);
    return kept;
  } catch {
    try { await rm(tmp, { force: true }); } catch {}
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

// The metrics of a sample: the stored metadata when the line has it (a restart before the first poll), the id as the label otherwise (the old log format).
export function metricsOfSample(s: Sample | undefined): Metric[] {
  if (!s) return [];
  return Object.entries(s.v).map(([id, value]) => (s.m?.[id] ? { id, ...s.m[id]!, value } : { id, label: id, value }));
}

// At most recent + buckets points for the panel: the newest `recent` points stay raw, the older ones are averaged (time and value) into `buckets` equal time slices of their span.
// Points older than the retention are dropped; an empty slice leaves a gap.
export function downsample(points: [number, number][], now: number, o: { recent: number; buckets: number } = { recent: 30, buckets: 30 }): [number, number][] {
  const pts = points.filter((p) => p[0] >= now - retentionMs());
  if (pts.length <= o.recent) return pts;
  const old = pts.slice(0, pts.length - o.recent), fresh = pts.slice(pts.length - o.recent);
  if (old.length <= o.buckets) return [...old, ...fresh];
  const t0 = old[0][0], span = fresh[0][0] - t0, sums: { n: number; t: number; v: number }[] = Array.from({ length: o.buckets }, () => ({ n: 0, t: 0, v: 0 }));
  for (const [t, v] of old) { const b = sums[Math.min(o.buckets - 1, Math.floor(((t - t0) / span) * o.buckets))]; b.n++; b.t += t; b.v += v; }
  return [...sums.filter((b) => b.n).map((b): [number, number] => [Math.round(b.t / b.n), b.v / b.n]), ...fresh];
}

// The history of every metric of ONE source in one pass over its samples (a source can have hundreds of metrics): id -> [at, value] pairs, numbers only, oldest first.
export function seriesAll(samples: Sample[]): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  for (const s of samples) for (const [id, v] of Object.entries(s.v)) if (typeof v === 'number') { const a = out.get(id); if (a) a.push([s.at, v]); else out.set(id, [[s.at, v]]); }
  return out;
}

// What the sink keeps in memory per source (the log file is the 24 h store): at most MEM_CAP samples, newest MEM_RAW raw, the older ones thinned by averaging neighbours.
// Thinned samples hold numbers only, which is all a history needs.
export const MEM_CAP = 400, MEM_RAW = 100;
export function thin(samples: Sample[], cap = MEM_CAP, raw = MEM_RAW): Sample[] {
  if (samples.length <= cap) return samples;
  const old = samples.slice(0, samples.length - raw), out: Sample[] = [];
  const nums = (s: Sample) => Object.entries(s.v).filter(([, v]) => typeof v === 'number') as [string, number][];
  for (let i = 0; i < old.length; i += 2) {
    const a = old[i], b = old[i + 1], v: Record<string, number> = Object.fromEntries(nums(a));
    if (b) for (const [id, x] of nums(b)) v[id] = id in v ? (v[id] + x) / 2 : x;
    out.push({ type: 'metrics_sample', at: b ? Math.round((a.at + b.at) / 2) : a.at, source: a.source, v });
  }
  return [...out, ...samples.slice(samples.length - raw)];
}
