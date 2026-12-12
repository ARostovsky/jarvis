// Pins: the user's own canned messages. One list per project (the key is the normalized project path of a workspace) and one global list for workspaces without a project.
// Stored in $XDG_CONFIG_HOME/jarvis/pins.json as {version: 2, pins: [...global], projects: {<key>: [...]}}, read at every call, never cached, written through a temp file and rename.
// A version 1 file ({version: 1, pins}) reads as the global list with no projects and is written as version 2 by the next change. A version above 2 is never rewritten: a change is refused with 409.
// A missing or corrupt file reads as empty lists; a corrupt one is renamed to pins.json.bad-<time> before the next change writes a new file. Pure Node: no SDK and no import of agents.ts.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export type Side = 'left' | 'right';
export type Pin = { id: string; label: string; text: string; side: Side }; // which side of the circle the tag is on
export const MAX_PINS = 12, MAX_TEXT = 4000, MAX_LABEL = 40; // MAX_PINS per list
type State = { pins: Pin[]; projects: Record<string, Pin[]> };

export const pinsFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'jarvis', 'pins.json');

const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

// On read: bad entries are dropped, a duplicate id keeps its first pin, a label over MAX_LABEL is cut to it, and only the first MAX_PINS of a list show. The file itself is not changed by a read.
function clean(list: unknown): Pin[] {
  const seen = new Set<string>(), out: Pin[] = [];
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p.id !== 'string' || seen.has(p.id) || typeof p.text !== 'string' || !p.text.trim() || p.text.trim().length > MAX_TEXT) continue;
    seen.add(p.id);
    out.push({ id: p.id, label: str(p.label).slice(0, MAX_LABEL), text: p.text.trim(), side: p.side === 'left' ? 'left' : 'right' }); // no or any other side value: right
  }
  return out.slice(0, MAX_PINS);
}

// null when the file is missing or is not a pins file.
function load(): State | null {
  try {
    const j = JSON.parse(readFileSync(pinsFile(), 'utf8'));
    if (!Array.isArray(j?.pins)) return null;
    const projects: Record<string, Pin[]> = {};
    if (j.projects && typeof j.projects === 'object') for (const k of Object.keys(j.projects)) projects[k] = clean(j.projects[k]);
    return { pins: clean(j.pins), projects };
  } catch { return null; }
}

// The list of a project; without a key the global one.
export function readPins(key?: string): Pin[] {
  const s = load();
  return (key === undefined ? s?.pins : s?.projects[key]) ?? [];
}

// Rewrites only the list of `key`: the file is read as raw JSON, so the other lists and unknown fields stay as they are. `fn` gets the raw entries of the list and returns the new ones.
// A file with a version above 2 is refused (409) and left alone; a corrupt one is renamed to pins.json.bad-<time> and replaced.
function mutate<T>(key: string | undefined, fn: (raw: any[]) => { list: any[]; out: T }): T {
  const file = pinsFile();
  let j: any = null, bad = false;
  if (existsSync(file)) {
    try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { j = null; }
    if (typeof j?.version === 'number' && j.version > 2) fail(`pins file is version ${j.version}, this Jarvis writes version 2; update Jarvis`, 409);
    if (!Array.isArray(j?.pins)) { j = null; bad = true; }
  }
  j ??= { pins: [], projects: {} };
  if (!j.projects || typeof j.projects !== 'object' || Array.isArray(j.projects)) j.projects = {};
  const cur = key === undefined ? j.pins : j.projects[key];
  const { list, out } = fn(Array.isArray(cur) ? [...cur] : []);
  if (key === undefined) j.pins = list; else j.projects[key] = list;
  j.version = 2;
  mkdirSync(dirname(file), { recursive: true });
  if (bad) renameSync(file, `${file}.bad-${Date.now()}`); // keep what the user had
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 2, ...j }, null, 2) + '\n');
  renameSync(tmp, file);
  return out;
}

const checkText = (v: unknown) => { const t = str(v); if (!t) fail('text is empty'); if (t.length > MAX_TEXT) fail(`text is over ${MAX_TEXT} characters`); return t; };
const checkLabel = (v: unknown) => { const l = str(v); if (l.length > MAX_LABEL) fail(`label is over ${MAX_LABEL} characters`); return l; };

export const listPins = (key?: string) => ({ pins: readPins(key), max: MAX_PINS });

export function addPin(key: string | undefined, i: { text?: unknown; label?: unknown; side?: unknown }): Pin {
  return mutate(key, (raw) => {
    if (clean(raw).length >= MAX_PINS) fail(`a list holds at most ${MAX_PINS} pins: delete one first`);
    const p: Pin = { id: `pin-${randomBytes(4).toString('hex')}`, label: checkLabel(i.label), text: checkText(i.text), side: i.side === 'left' ? 'left' : 'right' };
    return { list: [...raw, p], out: p };
  });
}

const at = (raw: any[], id: string) => raw.findIndex((x) => x?.id === id && clean([x]).length === 1);

// Only the fields that are present change; other fields of the entry stay.
export function updatePin(key: string | undefined, id: string, i: { text?: unknown; label?: unknown }): Pin {
  return mutate(key, (raw) => {
    const n = at(raw, id);
    if (n < 0) return fail(`no pin ${id}`, 404);
    const e = { ...raw[n] };
    if (i.text !== undefined) e.text = checkText(i.text);
    if (i.label !== undefined) e.label = checkLabel(i.label);
    raw[n] = e;
    return { list: raw, out: clean([e])[0] };
  });
}

export function deletePin(key: string | undefined, id: string) {
  mutate(key, (raw) => {
    const n = at(raw, id);
    if (n < 0) fail(`no pin ${id}`, 404);
    raw.splice(n, 1);
    return { list: raw, out: undefined };
  });
}

// Unknown ids are ignored, pins not listed keep their order after the listed ones (as for workspaces). `sides` ({id: 'left' | 'right'}) also sets the side of those pins; other values are ignored.
export function reorderPins(key: string | undefined, ids: string[], sides: Record<string, unknown> = {}) {
  mutate(key, (raw) => {
    const first: any[] = [];
    for (const id of ids) { const n = at(raw, id); if (n >= 0) first.push(...raw.splice(n, 1)); }
    for (const e of first) if (sides[e.id] === 'left' || sides[e.id] === 'right') e.side = sides[e.id];
    return { list: [...first, ...raw], out: undefined };
  });
}
