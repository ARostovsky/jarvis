// The Metrics panel layout of one workspace: metrics-ui.json in its data folder (where events.jsonl lives). Written on change only, never on close; a first open seeds it from the newest layout of another workspace of the same project.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The same shape the client keeps: the panel switch, hidden sources, visibility overrides, the order of the cards and their metrics, group headers, sparklines.
export type MetricsUi = { panel: boolean; hidden: string[]; over: Record<string, boolean>; order: { s: string[]; m: Record<string, string[]> }; groups: boolean; graphs: boolean };

export const metricsUiFile = (wsDir: string) => join(wsDir, 'metrics-ui.json');

const names = (a: unknown): string[] => (Array.isArray(a) ? [...new Set(a.filter((x): x is string => typeof x === 'string'))] : []);
const bool = (v: unknown, dflt: boolean) => (typeof v === 'boolean' ? v : dflt);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// Any JSON, from a client or a hand-edited file, reads as a clean config; junk in a field falls back to its default. The key order is fixed, so two configs compare as strings.
export function normMetricsUi(raw: unknown): MetricsUi {
  const o = obj(raw), order = obj(o.order), over = obj(o.over), m = obj(order.m);
  const own: Record<string, boolean> = {}, ids: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(over)) if (typeof v === 'boolean') own[k] = v;
  for (const [k, v] of Object.entries(m)) if (names(v).length) ids[k] = names(v);
  return {
    panel: bool(o.panel, false),
    hidden: names(o.hidden),
    over: own,
    order: { s: names(order.s), m: ids },
    groups: bool(o.groups, false),
    graphs: bool(o.graphs, true),
  };
}

export const metricsUiDefaults = (): MetricsUi => normMetricsUi(undefined);

// Undefined when the file is missing or not valid JSON: the caller seeds a new one over it.
export function readMetricsUi(file: string): MetricsUi | undefined {
  try { return normMetricsUi(JSON.parse(readFileSync(file, 'utf8'))); } catch { return undefined; }
}

// The pattern of the sample log: write a temp file, rename it over the target, so a crash or a full disk loses nothing.
export function writeMetricsUi(file: string, ui: MetricsUi): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try { writeFileSync(tmp, `${JSON.stringify(ui)}\n`); renameSync(tmp, file); }
  catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
}

// GET: the config of one workspace. An absent file seeds from the newest (mtime) metrics-ui.json of another workspace of the same project, else the defaults; the seeded result is written (the one write of a first open).
export function seedMetricsUi(file: string, seeds: string[]): MetricsUi {
  const own = readMetricsUi(file);
  if (own) return own;
  let best: MetricsUi | undefined, bestAt = -1;
  for (const s of seeds) {
    const ui = readMetricsUi(s);
    const at = ui ? statSync(s, { throwIfNoEntry: false })?.mtimeMs ?? -1 : -1;
    if (ui && at > bestAt) { best = ui; bestAt = at; }
  }
  const out = best ?? metricsUiDefaults();
  writeMetricsUi(file, out);
  return out;
}

// PATCH: write only when the payload differs from the stored state, so an identical save changes nothing (mtime included).
export function saveMetricsUi(file: string, ui: unknown): MetricsUi {
  const next = normMetricsUi(ui);
  const now = readMetricsUi(file) ?? metricsUiDefaults();
  if (JSON.stringify(now) !== JSON.stringify(next)) writeMetricsUi(file, next);
  return next;
}
