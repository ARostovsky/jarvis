// The zone order of the panel strip: panel-order.json in the workspace data folder (where events.jsonl lives), the pattern of metrics-ui.json. Written on change only, never on close; a first open seeds it from the newest order of another workspace of the same project. No file means the built-in rank order until the first drag.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The same shape the client keeps: the zone order as a flat list of panelIds, because the drag unit is the zone and pipelines are separate panelIds.
export type PanelOrder = { order: string[] };

export const panelOrderFile = (wsDir: string) => join(wsDir, 'panel-order.json');

const names = (a: unknown): string[] => (Array.isArray(a) ? [...new Set(a.filter((x): x is string => typeof x === 'string'))] : []);

// Any JSON, from a client or a hand-edited file, reads as a clean list: only string entries survive, duplicates fold, everything else falls back to the empty list (the built-in rank order). The key order is fixed, so two lists compare as strings.
export function normPanelOrder(raw: unknown): PanelOrder {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { order?: unknown }).order : raw;
  return { order: names(o) };
}

// Undefined when the file is missing or not valid JSON: the caller seeds a new one over it.
export function readPanelOrder(file: string): PanelOrder | undefined {
  try { return normPanelOrder(JSON.parse(readFileSync(file, 'utf8'))); } catch { return undefined; }
}

// The pattern of the sample log: write a temp file, rename it over the target, so a crash or a full disk loses nothing.
export function writePanelOrder(file: string, o: PanelOrder): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try { writeFileSync(tmp, `${JSON.stringify(o)}\n`); renameSync(tmp, file); }
  catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
}

// GET: the order of one workspace. An absent file seeds from the newest (mtime) panel-order.json of another workspace of the same project; with no sibling nothing is written and the caller reads undefined (the rank order until the first drag).
export function seedPanelOrder(file: string, seeds: string[]): PanelOrder | undefined {
  const own = readPanelOrder(file);
  if (own) return own;
  let best: PanelOrder | undefined, bestAt = -1;
  for (const s of seeds) {
    const o = readPanelOrder(s);
    const at = o ? statSync(s, { throwIfNoEntry: false })?.mtimeMs ?? -1 : -1;
    if (o && at > bestAt) { best = o; bestAt = at; }
  }
  if (best) writePanelOrder(file, best);
  return best;
}

// PATCH: write only when the payload differs from the stored state, so an identical drop changes nothing (mtime included). A missing file compares as null, so the first drop always writes.
export function savePanelOrder(file: string, raw: unknown): PanelOrder {
  const next = normPanelOrder(raw);
  const now = readPanelOrder(file) ?? null;
  if (JSON.stringify(now) !== JSON.stringify(next)) writePanelOrder(file, next);
  return next;
}
