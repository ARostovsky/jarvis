// The pipeline catalog: spec files in <workspace data>/pipelines/<name>.yaml, found by name or by absolute path. File access only; parsing and validation stay in src/pipeline/pipeline.ts, so `pipeline_start`, `pipeline_list` and `jarvis pipeline-check` all use the same parse().
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { formats, versionNotice } from '../formats.ts';
import { parse, PipelineSpecError, versionMissing, type Spec } from './pipeline.ts';

export const MAX_SPEC_BYTES = 64 * 1024, MAX_LISTED = 50, SPEC_NAME = /^[a-z0-9-]{1,40}$/;
export const NO_DATA = 'no workspace data folder given: pass an absolute path, or the folder with --data';
const DEFAULT_MAX_ATTEMPTS = 2;

// Reads a plain file without following a symlink, capped in size.
export function readPlain(path: string, max: number): string {
  if (!isAbsolute(path)) throw new Error(`${JSON.stringify(path)} must be an absolute path`);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${path} is not a plain file`);
    if (st.size > max) throw new Error(`${path} is larger than ${max / 1024} KB`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

// <workspace data>/pipelines, which must stay inside the workspace data folder: a link that leads elsewhere is refused.
export function catalogDir(data: string): string {
  const dir = join(data, 'pipelines');
  let real: string, home: string;
  try { real = realpathSync(dir); home = realpathSync(data); } catch { return dir; } // missing: reading it fails with its own error
  if (real !== join(home, 'pipelines')) throw new Error(`${dir} leads outside the workspace data folder`);
  return dir;
}

// The file a `spec` argument names: a name in the catalog, or an absolute path of a .yaml file.
export function specFile(ref: string, data?: string): string {
  if (SPEC_NAME.test(ref)) {
    if (!data) throw new Error(NO_DATA);
    return join(catalogDir(data), `${ref}.yaml`);
  }
  if (!isAbsolute(ref)) throw new Error(`spec ${JSON.stringify(ref)} must be an absolute path (or a spec name of a-z 0-9 -, at most 40 chars)`);
  if (!ref.endsWith('.yaml')) throw new Error(`spec ${JSON.stringify(ref)} must be a .yaml file`);
  return ref;
}

export type Resolved = { file: string; text: string; hash: string; spec: Spec };
export const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
export function resolveSpec(ref: string, data?: string): Resolved {
  const file = specFile(ref, data), text = readPlain(file, MAX_SPEC_BYTES);
  return { file, text, hash: hashOf(text), spec: parse(text, file) };
}

export const goalText = (s: Spec) => (s.goal.done === 'all' ? 'all' : `done ${s.goal.done}`);
const firstError = (e: unknown) => (e instanceof PipelineSpecError ? e.errors[0] : (e as Error).message);

export type SpecInfo = { name: string; file: string; error?: string; description?: string; steps?: number; source?: string; goal?: string; pool?: number; version?: number; outdated?: true };
// The specs of the catalog, by name. An invalid file is listed with its first error, never fails the list. `more` counts the files beyond the cap.
export function listSpecs(data: string): { specs: SpecInfo[]; more: number } {
  const dir = catalogDir(data);
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort(); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const specs = files.slice(0, MAX_LISTED).map((f): SpecInfo => {
    const name = f.slice(0, -'.yaml'.length), file = join(dir, f);
    if (!SPEC_NAME.test(name)) return { name, file, error: `${file}: a spec is started by name only when its file name is a-z 0-9 - (at most 40 chars) plus .yaml` };
    try {
      const s = parse(readPlain(file, MAX_SPEC_BYTES), file);
      return { name, file, description: s.description, steps: Object.keys(s.steps).length, source: s.source.kind, goal: goalText(s), pool: s.pool, version: s.version, ...(s.version < formats().spec.current && { outdated: true as const }) };
    } catch (e) { return { name, file, error: firstError(e) }; }
  });
  return { specs, more: Math.max(0, files.length - MAX_LISTED) };
}

// ---- Checks that do not fail a spec ----
const SECRET = /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{10,}|xox[abprs]-[A-Za-z0-9-]{5,}|-----BEGIN [A-Z ]*KEY|password\s*[:=]\s*\S+|token=\S+/i;

export function specWarnings(spec: Spec, text: string, file: string): string[] {
  const out: string[] = [], names = Object.keys(spec.steps);
  const next = (n: string) => [...Object.values(spec.steps[n].on), spec.steps[n].on_exhausted].filter((t): t is string => !!t && Object.hasOwn(spec.steps, t));
  const reach = (from: string) => { const seen = new Set<string>([from]); for (const n of seen) for (const t of next(n)) seen.add(t); return seen; };
  if (spec.source.kind === 'agent' && !spec.source.prompt.includes('{{seen}}')) out.push('the source prompt has no {{seen}}: the intake agent is not told which items are taken, so it may offer the same one again (a repeated id is refused)');
  for (const [n, st] of Object.entries(spec.steps)) if (st.kind === 'watch') out.push(`step "${n}" is a watch step on status source "${st.status_source}": pipeline_start refuses the spec unless that status source is approved and enabled for the workspace that starts it, and a step before it must report REF: <external id>`);
  for (const [n, c] of Object.entries(spec.checks ?? {})) out.push(`check "${n}" reads status source "${c.source}": pipeline_start refuses the spec unless that status source is approved and enabled for the workspace that starts it, and its idPattern accepts the id${c.id.includes('{{ref}}') ? '; with {{ref}} the check starts once the item has a REF' : ''}`);
  for (const [n, st] of Object.entries(spec.steps)) if (st.agent?.reuse) {
    if (st.workdir === 'item') out.push(`step "${n}" reuses its agent but has workdir item: an item's worktree goes when the item ends, so the agent is reused only within one item (a loop back to this step), never for the next item; use workdir: none to reuse it across items`);
    if (/review/i.test(n)) out.push(`step "${n}" reuses its agent: a reviewer that kept the context of earlier items loses its fresh eyes`);
  }
  const fromStart = reach(spec.start);
  for (const n of names) if (!fromStart.has(n)) out.push(`step "${n}" is not reachable from start "${spec.start}"`);
  // Role ids are checked where the pipeline starts, against the squad of that workspace: this check runs without one.
  if (Object.values(spec.steps).some((s) => s.agent?.role) || (spec.source.kind === 'agent' && !!spec.source.agent?.role))
    out.push('the step and intake roles resolve against the squad of the workspace when the pipeline starts: pipeline-check cannot resolve the squad here, so it cannot tell whether it knows those roles (an unknown role fails the spawn, which pauses the pipeline)');
  // A loop that a move closes leaves after the smallest max_attempts of its steps: warn when even that is above the default. An agent or watch step closes a loop only through `failed`; a script step may close one through any of its `on` keys (an exit code, a verdict or else).
  const seen = new Set<string>();
  for (const u of names) for (const k of spec.steps[u].kind === 'script' ? Object.keys(spec.steps[u].on) : ['failed']) {
    const v = spec.steps[u].on[k];
    if (!v || !Object.hasOwn(spec.steps, v) || !reach(v).has(u)) continue;
    const loop = names.filter((x) => reach(v).has(x) && reach(x).has(u)).sort(), key = loop.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    if (Math.min(...loop.map((x) => spec.steps[x].max_attempts)) > DEFAULT_MAX_ATTEMPTS) out.push(`steps ${loop.join(', ')} loop through ${k} and every one allows more than ${DEFAULT_MAX_ATTEMPTS} attempts: lower max_attempts of one of them`);
  }
  text.split('\n').forEach((l, i) => { if (SECRET.test(l)) out.push(`${file}:${i + 1}: text that looks like a secret; name an environment variable the step agent reads instead`); });
  return out;
}

// `warning:` lines for a spec of an older format version (the first line carries the prefix, the changelog lines follow indented); [] when current.
export const versionWarn = (spec: Spec, text: string): string[] => versionNotice(formats().spec, spec.version, versionMissing(text)).map((l, i) => (i ? l : `warning: ${l}`));

// What `jarvis pipeline-check` prints: `OK ...` plus warnings, or one `<file>:<line>:<col>: <message>` per error. No server, no API.
export function pipelineCheck(ref: string, data?: string): { ok: boolean; text: string } {
  let file: string;
  try { file = specFile(ref, data); } catch (e) { return { ok: false, text: (e as Error).message }; }
  try {
    const text = readPlain(file, MAX_SPEC_BYTES), s = parse(text, file);
    return { ok: true, text: [`OK ${s.pipeline}: ${Object.keys(s.steps).length} steps, source ${s.source.kind}, goal ${goalText(s)}, pool ${s.pool}`, `format version ${s.version} (current ${formats().spec.current})`, ...versionWarn(s, text), ...specWarnings(s, text, file).map((w) => `warning: ${w}`)].join('\n') };
  } catch (e) {
    if (e instanceof PipelineSpecError) return { ok: false, text: e.errors.join('\n') };
    const m = (e as Error).message;
    return { ok: false, text: m.startsWith(file) ? m : `${file}: ${m}` };
  }
}
