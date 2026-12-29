// The two JSON Schemas of the runner feature (runner manifest, runners config): loaded once, compiled with zod, and turned into plain messages.
// A message has the form `<file>: <path> (<title>) <why>. Allowed: <x-allowed>.` and never shows regexes or schema words.
import { readFileSync } from 'node:fs';
import { z } from 'zod';

// 'connections' and 'squads' are registered here once, so later tasks never edit this file; the squads schema file itself lands with the squads module.
export type SchemaName = 'manifest' | 'config' | 'collector-config' | 'collector-manifest' | 'pipeline-config' | 'voice-config' | 'connections' | 'squads' | 'crons' | 'telegram';
type Node = Record<string, any>;
export type Problem = { path: (string | number)[]; message: string; mustHave: boolean };

const FILES: Record<SchemaName, URL> = {
  manifest: new URL('../../templates/runner-source/schema.json', import.meta.url),
  config: new URL('./runners-config.schema.json', import.meta.url),
  'collector-config': new URL('../metric-collectors/metric-collectors-config.schema.json', import.meta.url),
  'collector-manifest': new URL('../../templates/metric-collector/schema.json', import.meta.url),
  'pipeline-config': new URL('../pipeline/pipelines-config.schema.json', import.meta.url),
  'voice-config': new URL('../voice/voice.schema.json', import.meta.url),
  connections: new URL('../agents/connections.schema.json', import.meta.url),
  squads: new URL('../agents/squads.schema.json', import.meta.url),
  crons: new URL('../crons/crons.schema.json', import.meta.url),
  telegram: new URL('../telegram/telegram.schema.json', import.meta.url),
};
const raws = new Map<SchemaName, Node>(), validators = new Map<SchemaName, z.ZodType>();

// The raw JSON Schema (parsed once).
export function schemaOf(name: SchemaName): Node {
  let s = raws.get(name);
  if (!s) raws.set(name, s = JSON.parse(readFileSync(FILES[name], 'utf8')));
  return s!;
}
function validator(name: SchemaName): z.ZodType {
  let v = validators.get(name);
  if (!v) validators.set(name, v = z.fromJSONSchema(schemaOf(name)) as z.ZodType);
  return v!;
}

// The schema node of a path: properties by name, items for a list index, additionalProperties for any other member of a record. Undefined when the path leaves the schema.
// A node reached through a $ref (only #/$defs/... pointers are used) or an allOf overlay is resolved first, so
// field titles and rule texts survive the factoring; a schema without $ref (runners, collectors, pipelines,
// squads) never enters the deref.
const nodeOf = (root: Node, ref: string): Node => {
  for (const seg of ref.replace(/^#\//, '').split('/')) root = root[seg] as Node;
  return root;
};
const deref = (name: SchemaName, n: Node): Node => {
  if (n.$ref) n = nodeOf(schemaOf(name), n.$ref);
  if (n.allOf) n = { ...deref(name, n.allOf[0]), ...n }; // the required/x-required-group overlay wins over the $defs node
  return n;
};
export function nodeAt(name: SchemaName, path: (string | number)[]): Node | undefined {
  let n: Node | undefined = schemaOf(name);
  for (const seg of path) {
    if (!n) return undefined;
    n = deref(name, n);
    n = typeof seg === 'number' ? n.items : n.properties?.[seg] ?? (typeof n.additionalProperties === 'object' ? n.additionalProperties : undefined);
  }
  return n ? deref(name, n) : n;
}
// True when `value` fits the schema node at `path` (type and range of one property, nothing else).
const props = new Map<string, z.ZodType>();
export function propertyFits(name: SchemaName, path: (string | number)[], value: unknown): boolean {
  const k = `${name}:${path.join('.')}`;
  let v = props.get(k);
  if (!v) { const node = nodeAt(name, path); props.set(k, v = z.fromJSONSchema(node as any) as z.ZodType); }
  return v!.safeParse(value).success;
}
// Names of the properties of an object node (the top level when `path` is empty).
export const propertyNames = (name: SchemaName, path: (string | number)[] = []) => Object.keys(nodeAt(name, path)?.properties ?? {});

const pathLabel = (path: (string | number)[]) => path.map((s, i) => (typeof s === 'number' ? ` item ${s + 1}` : `${i ? '.' : ''}${s}`)).join('').replace(/^ /, '');
const show = (v: unknown) => { const t = JSON.stringify(v) ?? 'undefined'; return t.length > 60 ? `${t.slice(0, 57)}...` : t; };
// The closest node on the path that has a title and a rule text.
const named = (name: SchemaName, path: (string | number)[]): Node => {
  for (let i = path.length; i > 0; i--) { const n = nodeAt(name, path.slice(0, i)); if (n?.title && n['x-allowed']) return n; }
  return { title: 'setting', 'x-allowed': 'a value of the right kind' };
};
const valueAt = (v: unknown, path: (string | number)[]) => path.reduce<any>((o, k) => (o === null || typeof o !== 'object' ? undefined : o[k]), v);

// One message about a field. `why` completes "<path> (<title>) ..."; `allowed` defaults to the x-allowed text of the field. `tail` is added last.
export function fieldMessage(name: SchemaName, file: string, path: (string | number)[], why: string, allowed?: string, tail = ''): string {
  const node = named(name, path);
  return `${file}: ${pathLabel(path)} (${node.title}) ${why}. Allowed: ${allowed ?? node['x-allowed']}.${tail}`.replace(/\s*\n\s*/g, ' ');
}

type Issue = { code: string; path: PropertyKey[]; keys?: string[]; errors?: Issue[][]; issues?: Issue[] };
// Zod issues of one input as problems; a union of a record and a plain type reports the branch that looks like what the author wrote.
function problemsOf(name: SchemaName, file: string, input: unknown, issues: Issue[], base: (string | number)[] = []): Problem[] {
  const out: Problem[] = [];
  for (const i of issues) {
    const path = [...base, ...i.path.filter((s): s is string | number => typeof s !== 'symbol')];
    if (i.code === 'invalid_union' && i.errors) {
      const deep = i.errors.find((e) => e.some((x) => x.path.length || x.code === 'invalid_key'));
      if (deep) { out.push(...problemsOf(name, file, input, deep, path)); continue; }
    }
    if (i.code === 'invalid_key') { // a record member with a name that is not allowed: the rule of the record, the bad name in the text
      const key = String(path.at(-1)), parent = path.slice(0, -1);
      out.push({ path: parent, mustHave: false, message: fieldMessage(name, file, parent, `has the name ${show(key)}`) });
      continue;
    }
    if (i.code === 'unrecognized_keys') {
      for (const k of i.keys ?? []) out.push({ path, mustHave: false, message: `${file}: "${pathLabel([...path, k])}" is not a known setting. Remove it or check the spelling.` });
      continue;
    }
    const value = valueAt(input, path);
    if (!path.length) { out.push({ path, mustHave: true, message: `${file}: the file holds ${show(value)}. Allowed: one JSON object.` }); continue; }
    const why = value === undefined ? 'is missing' : `is ${show(value)}`;
    const node = nodeAt(name, path);
    out.push({ path, mustHave: node?.['x-required-group'] === 'must-have' || (!node && path.length === 0), message: fieldMessage(name, file, path, why) });
  }
  return out;
}

// Validates `value` against a schema. Returns one problem per fault, with its message; [] when valid. `mustHave` is true for a fault in a field marked x-required-group "must-have".
// The config messages end with what happens next: the server does not start, or a default is used.
export function validateAgainst(name: SchemaName, value: unknown, file: string): Problem[] {
  const r = validator(name).safeParse(value);
  if (r.success) return [];
  return problemsOf(name, file, value, r.error.issues as unknown as Issue[]).map((p) => {
    if ((!name.endsWith('config') && name !== 'connections' && name !== 'squads') || p.message.endsWith('Remove it or check the spelling.')) return p;
    const d = nodeAt(name, p.path)?.default;
    return { ...p, message: p.mustHave ? `${p.message} Jarvis does not start.` : d === undefined ? `${p.message} Ignoring it.` : `${p.message} Using the default ${show(d)}.` };
  });
}
