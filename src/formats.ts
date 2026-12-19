// Format versions of the files a user writes: the pipeline spec (`version`), the runner manifest and the metric collector manifest (`schema`). Pure rules plus the changelog table; no imports from runners/ or pipeline/.
// Jarvis never rewrites such a file and never migrates it: it reads the version, refuses a file it cannot read, and prints what changed so the user (or an agent) migrates by hand. docs/FORMAT-CHANGES.md holds the same text; a test compares the two.
import { readFileSync } from 'node:fs';

export type Change = { summary: string; migrate: string[] };
export type FormatDef = {
  name: 'pipeline spec' | 'runner manifest' | 'metric collector manifest'; field: 'version' | 'schema';
  current: number; // the version Jarvis writes in templates and docs
  supported: number[]; // the versions Jarvis reads, always including `current`; an older one only while the author of the bump kept a reader (read in memory, the file is never rewritten)
  changes: Record<number, Change>; // key N: what changed from N-1 to N
};
export type Formats = { spec: FormatDef; manifest: FormatDef; collector: FormatDef };

// The pipeline spec is at version 2: step agents and intake agents name a squad `role` instead of a `model`, and `effort` shrank to low, medium, high. No backward compatibility: version 1 is refused with these changes. The two manifests are still at version 1: the optional `checks` key and `fields` output member are additions, not breaking changes; so are the optional pipeline keys `arbiter`, `escalate.to`, `escalate.rules` and `pool_autoscale`, and a spec `pool` that may be left out for the config default.
const BUILTIN: Formats = {
  spec: {
    name: 'pipeline spec', field: 'version', current: 2, supported: [2],
    changes: {
      2: {
        summary: 'step agents and intake agents name a squad role instead of a model',
        migrate: [
          'replace `model` under every step agent and the intake agent with `role`, a role id of the squad of the workspace (searcher, coder, reviewer, vision, planner or a custom one)',
          'keep `effort` at low, medium or high: xhigh and max are gone (a connection effort map translates them)',
          'set the version to 2',
        ],
      },
    },
  },
  manifest: { name: 'runner manifest', field: 'schema', current: 1, supported: [1], changes: {} },
  collector: { name: 'metric collector manifest', field: 'schema', current: 1, supported: [1], changes: {} },
};

// TEST ONLY: JARVIS_FORMATS_FILE names a JSON file `{spec?: {...}, manifest?: {...}, collector?: {...}}` (current, supported, changes) that replaces the table, so tests can exercise an "older" or "newer" file without a real bump. Read at each call; a bad file throws.
export function formats(): Formats {
  const path = process.env.JARVIS_FORMATS_FILE;
  if (!path) return BUILTIN;
  const j = JSON.parse(readFileSync(path, 'utf8'));
  const one = (base: FormatDef, o: any, key: string): FormatDef => {
    if (o === undefined) return base;
    const d: FormatDef = { ...base, current: o.current ?? base.current, supported: o.supported ?? [o.current ?? base.current], changes: o.changes ?? {} };
    if (!Number.isInteger(d.current) || d.current < 1 || !Array.isArray(d.supported) || !d.supported.includes(d.current) || !d.supported.every((n) => Number.isInteger(n) && n >= 1 && n <= d.current)) throw new Error(`JARVIS_FORMATS_FILE ${key}: current must be a positive integer and supported must list integers up to it, including it`);
    return d;
  };
  return { spec: one(BUILTIN.spec, j.spec, 'spec'), manifest: one(BUILTIN.manifest, j.manifest, 'manifest'), collector: one(BUILTIN.collector, j.collector, 'collector') };
}

export class FormatVersionError extends Error {
  kind: 'invalid' | 'newer' | 'unsupported';
  constructor(message: string, kind: FormatVersionError['kind']) { super(message); this.kind = kind; }
}

const DOC = 'docs/FORMAT-CHANGES.md';
// The changes after version `from` up to the current one, as lines.
function changelog(def: FormatDef, from: number): string[] {
  const out: string[] = [];
  for (let n = from + 1; n <= def.current; n++) {
    const c = def.changes[n];
    out.push(`  ${def.field} ${n}: ${c?.summary ?? '(no entry in the changelog)'}`, ...(c?.migrate ?? []).map((m) => `    - ${m}`));
  }
  return [...out, `  see ${DOC}`];
}

// The version a file states. A missing field reads as 1. Throws FormatVersionError for a value that is not a positive integer, a newer version than this Jarvis knows, and an older one it no longer reads.
export function readVersion(def: FormatDef, raw: unknown): { version: number; missing: boolean } {
  const missing = raw === undefined;
  const v = missing ? 1 : raw;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new FormatVersionError(`${def.field} must be a positive integer (got ${JSON.stringify(v)})`, 'invalid');
  if (v > def.current) throw new FormatVersionError(`${def.name} is version ${v}, this Jarvis knows up to ${def.current}: update Jarvis, or write the file in version ${def.current}`, 'newer');
  if (!def.supported.includes(v)) throw new FormatVersionError([`Jarvis no longer reads ${def.name} version ${v}; it writes ${def.current}. Changes since:`, ...changelog(def, v), ...(missing ? [`  no ${def.field} field: read as 1; add \`${def.field}: 1\` before migrating`] : [])].join('\n'), 'unsupported');
  return { version: v, missing };
}

// Warning lines for a file that is readable but older than the current version; [] when current. `missing`: the file has no version field.
export function versionNotice(def: FormatDef, version: number, missing = false): string[] {
  if (version >= def.current) return [];
  return [`${def.name} is version ${version}, Jarvis writes ${def.current}. Changes since:`, ...changelog(def, version), ...(missing ? [`  no ${def.field} field: read as 1; add \`${def.field}: 1\` before migrating`] : [])];
}

// The places in the docs that state the current versions (the table in FORMAT-CHANGES.md, "Jarvis is at `N`" in PIPELINES.md, RUNNERS.md and METRIC-COLLECTORS.md) against `current`. Returns the problems.
export function currentVersionProblems(docs: { changes: string; pipelines: string; runnerSources: string; metricCollectors: string }, f: Formats): string[] {
  const out: string[] = [], { spec, manifest, collector } = f;
  const row = (md: string, name: string, field: string) => md.match(new RegExp(`^\\| ${name} \\| \`${field}\` \\| (\\d+) \\|`, 'm'))?.[1];
  const check = (where: string, got: string | undefined, want: number) => { if (got !== String(want)) out.push(`${where}: says ${got ?? 'nothing'}, current is ${want}`); };
  check('docs/FORMAT-CHANGES.md, Pipeline spec row', row(docs.changes, 'Pipeline spec', 'version'), spec.current);
  check('docs/FORMAT-CHANGES.md, Runner manifest row', row(docs.changes, 'Runner manifest', 'schema'), manifest.current);
  check('docs/PIPELINES.md, "Jarvis is at"', docs.pipelines.match(/Jarvis is at `(\d+)`/)?.[1], spec.current);
  check('docs/RUNNERS.md, "Jarvis is at"', docs.runnerSources.match(/Jarvis is at `(\d+)`/)?.[1], manifest.current);
  check('docs/METRIC-COLLECTORS.md, "Jarvis is at"', docs.metricCollectors.match(/Jarvis is at `(\d+)`/)?.[1], collector.current);
  return out;
}

// Compares the changes table with docs/FORMAT-CHANGES.md: each entry needs a section `## <Spec|Manifest> N (from N-1)` holding its summary and a `- [ ] step` per migrate step, and no section may lack an entry. Returns the problems.
export function changelogProblems(md: string, f: Formats): string[] {
  const out: string[] = [], titles = { spec: 'Spec', manifest: 'Manifest' } as const;
  const sections = new Map<string, string>();
  for (const part of md.split(/^(?=## )/m)) { const h = part.match(/^## (Spec|Manifest) (\d+) \(from (\d+)\)/); if (h) sections.set(`${h[1]} ${h[2]}`, part); }
  for (const k of ['spec', 'manifest'] as const) {
    for (const [n, c] of Object.entries(f[k].changes)) {
      const s = sections.get(`${titles[k]} ${n}`);
      if (!s) { out.push(`${titles[k]} ${n}: no section in ${DOC}`); continue; }
      if (!s.includes(c.summary)) out.push(`${titles[k]} ${n}: summary differs from the table`);
      for (const m of c.migrate) if (!s.includes(`- [ ] ${m}`)) out.push(`${titles[k]} ${n}: migrate step missing: ${m}`);
    }
  }
  for (const key of sections.keys()) { const [t, n] = key.split(' '), k = t === 'Spec' ? 'spec' : 'manifest'; if (!f[k].changes[Number(n)]) out.push(`${key}: section without a table entry`); }
  return out;
}
