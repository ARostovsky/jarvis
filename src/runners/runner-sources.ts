// Runner sources: manifest validation, folder hashing and file rules, location rules, registry with staging and hash-pinned approval.
// Pure Node, no SDK and no import of agents.ts. The server runs only approved, unchanged runner source code (invariant 11).
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, openSync, readSync, closeSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { FormatVersionError, formats, readVersion, versionNotice } from '../formats.ts';
import { clamp, isObj, limits, NAME_RE } from './runner-manifest-parts.ts';
import { fieldMessage, validateAgainst } from './runner-schema.ts';
import { getRunnersConfig } from './runners-config.ts';

export { limits, NAME_RE };
// The default id rule. A manifest can only narrow it: both patterns must match.
export const DEFAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@#=+-]{0,199}$/;
export const NOTIFY = ['any', 'terminal', 'failed', 'none'] as const;
const BANNED_DIRS = new Set(['.venv', 'node_modules']);
// Row fields a slow_fields entry may name (`cost` means `costUsd`); never the identity or the state.
export const SLOW_FIELD_NAMES: Record<string, string> = { cost: 'costUsd', costUsd: 'costUsd', label: 'label', detail: 'detail', step: 'step', progress: 'progress', startedAt: 'startedAt', finishedAt: 'finishedAt', link: 'link', error: 'error' };

export type SlowField = { key: string; field: string; everyS: number };
// The manifest fields every source kind shares (runner and metric collector): enough for the folder, file and location rules.
export type SourceManifest = {
  name: string;
  command: string[]; args: string[]; cwd: string | null;
  env: { pass: string[]; set: Record<string, string> };
  cancel?: { command: string[]; args: string[] };
  screenshot?: string;
};
export type RunnerManifest = SourceManifest & {
  schema: number; /* manifest format version, see src/formats.ts */ name: string; description: string;
  label?: string; // optional display label: shown instead of the name in the UI; the name stays the id everywhere
  mode: 'oneshot' | 'daemon'; restartPolicy?: 'kill_on_stop' | 'survive'; // restartPolicy: daemon only
  command: string[]; args: string[]; cwd: string | null;
  pollS: number; timeoutS: number; queueTickS: number; slow: SlowField[];
  batch: boolean; batchPollS: number; // batch: one program run per sweep covers every due id (oneshot only); batchPollS paces the sweep
  idPattern: string; maxIds: number;
  env: { pass: string[]; set: Record<string, string> };
  needs: string[]; notify: (typeof NOTIFY)[number];
  screenshot?: string;
  cancel?: { command: string[]; args: string[] }; // optional: cancels one job on an explicit request, never in a poll
};
// Where runner sources must not live or run: notes folders, project folders, and Jarvis's own data.
export type Locations = { data: string; notes: string[]; projects: string[] };
export type FileInfo = { path: string; size: number; sha256: string };
export type Manifest = RunnerManifest;
export type Loaded<M extends SourceManifest = RunnerManifest> = { folder: string; manifest: M; sha256: string; files: FileInfo[]; warnings: string[] };
export type RunnerLoaded = Loaded<RunnerManifest>;
export type SourceInfo<M extends SourceManifest = RunnerManifest> = { name: string; state: 'approved' | 'unapproved' | 'changed' | 'invalid'; folder: string; manifest?: M; sha256?: string; error?: string; warnings?: string[] };
export type RunnerSourceInfo = SourceInfo<RunnerManifest>;
export type Approval = { sha256: string; approvedAt: string; files: FileInfo[]; manifestVersion?: number }; // manifestVersion: the manifest format version at approval; absent in an older record = 1

// The folder where runner sources are installed.
export const runnerSourcesDir = () => getRunnersConfig().paths.sourcesDir;
export const sizeText = (b: number) => (b % 1048576 === 0 ? `${b / 1048576} MB` : `${Math.round(b / 1024)} KB`);
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
// Streamed, for a file that is not read whole into memory.
function shaFile(p: string): string {
  const h = createHash('sha256'), buf = Buffer.alloc(65536), fd = openSync(p, 'r');
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}
// '30m', '90s', '1h' or null/true (the default 30m), clamped to the slow-field range. The form is checked by the schema.
function slowSeconds(v: unknown): number {
  const L = limits();
  if (v === null || v === true) return clamp(1800, L.minSlowS, L.maxSlowS);
  const m = /^(\d+(?:\.\d+)?)([smh])$/.exec(String(v))!;
  return clamp(Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] as 's' | 'm' | 'h'], L.minSlowS, L.maxSlowS);
}

// A manifest that is not valid: `message` is the first problem, `problems` all of them (one plain line each).
export class ManifestError extends Error {
  problems: string[];
  constructor(problems: string[]) { super(problems[0]); this.problems = problems; }
}
const FILE = 'manifest.json';
const msg = (path: (string | number)[], why: string, allowed?: string) => fieldMessage('manifest', FILE, path, why, allowed);
const countId = (list: string[]) => list.reduce((n, a) => n + a.split('{id}').length - 1, 0);
const LOADER_ENV = /^(PATH|PYTHONPATH|PYTHONHOME|NODE_OPTIONS|NODE_PATH|PERL5LIB|RUBYLIB|BASH_ENV|LD_AUDIT|LD_PRELOAD|LD_LIBRARY_PATH|LD_.*|DYLD_.*)$/;

// Rules the schema cannot say: they compare fields or look into texts. `raw` already has the right shape (the schema ran first), so lists and objects can be read directly.
function crossRules(raw: Record<string, any>, folderName: string | undefined): string[] {
  const out: string[] = [];
  if (folderName !== undefined && raw.name !== folderName) out.push(msg(['name'], `is "${raw.name}", but the folder is called "${folderName}"`, `the same as the folder name "${folderName}"`));
  if (raw.restart_policy !== undefined && raw.mode !== 'daemon') out.push(msg(['restart_policy'], `is set, but mode is ${JSON.stringify(raw.mode)}`, 'only with mode "daemon"'));
  if (raw.slow_fields != null && raw.mode !== 'oneshot') out.push(msg(['slow_fields'], `is set, but mode is ${JSON.stringify(raw.mode)}`, 'only with mode "oneshot"'));
  const args: string[] = raw.args ?? (raw.batch ? ['{ids}'] : ['{id}']);
  if (raw.batch) {
    // One program run per sweep carries every due id: the {ids} entry stands for all of them, a whole entry because it becomes many argv entries.
    const n = args.filter((a) => a === '{ids}').length;
    if (!n) out.push(msg(['args'], 'holds no {ids}: a batch runner gets every due item id in place of the {ids} entry', 'a list of up to 40 non-empty texts that holds the whole entry {ids} exactly once'));
    else if (n > 1) out.push(msg(['args'], `holds {ids} ${n} times`, 'a list of up to 40 non-empty texts that holds the whole entry {ids} exactly once'));
    if (args.some((a) => a !== '{ids}' && a.includes('{id'))) out.push(msg(['args'], 'holds a {id} or partial {ids} text outside the whole {ids} entry: a batch runner has no single item id', 'the whole entry {ids} exactly once, no other {id} or {ids} text'));
    if (raw.mode !== 'oneshot') out.push(msg(['batch'], `is true, but mode is ${JSON.stringify(raw.mode)}`, 'true only with mode "oneshot"'));
  } else if (args.some((a) => a.includes('{ids}'))) out.push(msg(['args'], 'uses {ids}, which is not supported: a runner serves one item', 'a list of up to 40 non-empty texts that holds {id} exactly once'));
  else if (countId(args) !== 1) out.push(msg(['args'], `holds {id} ${countId(args)} times`));
  const cmds: [string[], string[]][] = [[['command'], raw.command]];
  if (raw.cancel) {
    const c = raw.cancel, cargs: string[] = c.args;
    if (cargs.some((a) => a.includes('{ids}'))) out.push(msg(['cancel', 'args'], 'uses {ids}, which is not supported: cancel handles one item'));
    else if (countId(cargs) !== 1) out.push(msg(['cancel', 'args'], `holds {id} ${countId(cargs)} times`));
    if (c.command) cmds.push([['cancel', 'command'], c.command]);
  }
  for (const [path, list] of cmds) {
    if (list.some((e) => e.includes('{id'))) out.push(msg(path, 'holds {id} or {ids}, which belong in args'));
    if (/^claude/.test(basename(list[0])) || list.some((e) => basename(e) === 'claude')) out.push(msg(path, 'runs claude', 'a program that is not claude: runners are plain programs and never run an LLM'));
  }
  if (typeof raw.cwd === 'string' && raw.cwd.includes('\0')) out.push(msg(['cwd'], 'holds a zero byte'));
  const NUL_LISTS: [(string | number)[], unknown][] = [[['command'], raw.command], [['args'], raw.args], [['cancel', 'command'], raw.cancel?.command], [['cancel', 'args'], raw.cancel?.args], [['needs'], raw.needs], [['env', 'pass'], raw.env?.pass]];
  for (const [path, list] of NUL_LISTS) if (Array.isArray(list) && list.some((e) => String(e).includes('\0'))) out.push(msg(path, 'holds a zero byte'));
  for (const n of raw.env?.pass ?? []) if (/^(ANTHROPIC_|CLAUDE)/i.test(n)) out.push(msg(['env', 'pass'], `names ${n}`, 'names of variables that are not ANTHROPIC_ or CLAUDE variables'));
  for (const [k, v] of Object.entries<string>(raw.env?.set ?? {})) {
    if (/^(ANTHROPIC_|CLAUDE)/i.test(k) || LOADER_ENV.test(k)) out.push(msg(['env', 'set'], `names ${k}`, 'variable names that are not ANTHROPIC_, CLAUDE, PATH, LD_ or similar loader variables'));
    if (v.includes('\0')) out.push(msg(['env', 'set'], `holds a zero byte in ${k}`));
    if (raw.batch && v.includes('{id}')) out.push(msg(['env', 'set'], `uses {id} in ${k}, but a batch runner has no single item id`, 'values without {id}, or batch false'));
  }
  if (raw.idPattern !== undefined) { try { new RegExp(raw.idPattern); } catch { out.push(msg(['idPattern'], 'is not a valid regular expression')); } }
  if (typeof raw.description === 'string' && !raw.description.trim()) out.push(msg(['description'], 'is empty'));
  if (raw.batchPollS !== undefined && !raw.batch) out.push(msg(['batchPollS'], 'is set, but batch is false', 'a number of seconds, only with batch true'));
  return out;
}

// All problems of a manifest.json content, one plain line each; [] when valid. `folderName`, when given, must equal `name`.
export function manifestProblems(raw: unknown, folderName?: string): string[] {
  if (!isObj(raw)) return [`${FILE}: the file holds ${JSON.stringify(raw)?.slice(0, 40)}. Allowed: one JSON object.`];
  const { screenshot: _s, ...rest } = raw; // a bad screenshot is only a warning, see validateManifest
  const out = validateAgainst('manifest', rest, FILE).map((p) => p.message);
  return out.length ? out : crossRules(rest, folderName);
}

// Validates manifest.json content. `folderName`, when given, must equal `name`. Throws a ManifestError (first problem as message).
export function validateManifest(raw: unknown, folderName?: string): { manifest: RunnerManifest; warnings: string[] } {
  const warnings: string[] = [];
  if (isObj(raw) && raw.schema !== undefined) { // a newer or no longer read version gets the changelog text
    try { versionNotice(formats().manifest, readVersion(formats().manifest, raw.schema).version, false).forEach((l, i) => warnings.push(i ? l : `manifest: ${l}`)); } catch (e) { if (e instanceof FormatVersionError) throw new ManifestError([`manifest: ${e.message}`]); throw e; }
  }
  const problems = manifestProblems(raw, folderName);
  if (problems.length) throw new ManifestError(problems);
  const r = raw as Record<string, any>, L = limits(), D = getRunnersConfig().defaults;
  const mode: RunnerManifest['mode'] = r.mode;
  const pollBase = r.pollS ?? D.pollS; // batchPollS falls back to the same base when the manifest sets none
  const slow: SlowField[] = Object.entries<unknown>(r.slow_fields ?? {}).map(([key, v]) => ({ key, field: SLOW_FIELD_NAMES[key], everyS: slowSeconds(v) }));
  const manifest: RunnerManifest = {
    schema: r.schema, name: r.name, description: r.description.trim(), mode, ...(r.label !== undefined && { label: r.label.trim() }), ...(mode === 'daemon' && { restartPolicy: r.restart_policy ?? 'kill_on_stop' }),
    command: r.command, args: r.args ?? (r.batch ? ['{ids}'] : ['{id}']), cwd: r.cwd ?? null,
    pollS: clamp(pollBase, L.minPollS, L.maxPollS), timeoutS: clamp(r.timeoutS ?? D.timeoutS, L.minTimeoutS, L.maxTimeoutS), queueTickS: r.queueTickS ?? D.queueTickS,
    batch: r.batch === true, batchPollS: clamp(r.batchPollS ?? pollBase, L.minPollS, L.maxPollS),
    slow, idPattern: r.idPattern ?? DEFAULT_ID_RE.source, maxIds: Math.floor(clamp(r.maxIds ?? D.maxIds, 1, L.maxIdsCap)),
    env: { pass: r.env?.pass ?? [], set: r.env?.set ?? {} }, needs: r.needs ?? [], notify: r.notify ?? 'any',
  };
  if (r.cancel) manifest.cancel = { command: r.cancel.command ?? r.command, args: r.cancel.args };
  // An invalid screenshot never invalidates the runner source: it is dropped with a warning.
  if (r.screenshot !== undefined) {
    const s = screenshotRel(r.screenshot);
    if ('rel' in s) manifest.screenshot = s.rel; else warnings.push(`manifest: screenshot ignored (${s.warn})`);
  }
  return { manifest, warnings };
}

// The screenshot is only displayed, never run: png, webp or jpg, at most the folder size limit, a plain file inside the runner source folder.
export const SHOT_TYPES: Record<string, string> = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
// Syntax only (no disk): a relative path without `..`, with an image extension.
export function screenshotRel(v: unknown): { rel: string } | { warn: string } {
  if (typeof v !== 'string' || !v || v.length > 200 || v.includes('\0') || v.includes('\\')) return { warn: 'must be a relative path string' };
  if (isAbsolute(v) || /^[A-Za-z]:/.test(v)) return { warn: 'must not be an absolute path' };
  const segs = v.split('/');
  if (segs.some((x) => !x || x === '.' || x === '..')) return { warn: 'must stay inside the runner source folder (no "..", "." or empty parts)' };
  if (!SHOT_TYPES[segs[segs.length - 1].split('.').pop()!.toLowerCase()] || !segs[segs.length - 1].includes('.')) return { warn: 'must be a .png, .webp or .jpg file' };
  return { rel: segs.join('/') };
}
// Full check on disk for the manifest field `screenshot` of a folder. `abs` is only set for a valid file.
export function checkScreenshot(dir: string, raw: unknown): { rel: string; abs: string; type: string; size: number } | { warn: string; exclude?: string } | null {
  if (!isObj(raw) || raw.screenshot === undefined) return null;
  const s = screenshotRel(raw.screenshot);
  if ('warn' in s) return s;
  try {
    let abs = dir;
    const segs = s.rel.split('/');
    for (const [i, seg] of segs.entries()) {
      abs = join(abs, seg);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) return { warn: 'is or passes a symlink (not allowed)' };
      if (i === segs.length - 1) {
        if (!st.isFile()) return { warn: 'is not a plain file' };
        if (st.size > limits().maxFolderBytes) return { warn: `is larger than ${sizeText(limits().maxFolderBytes)}`, exclude: s.rel }; // too big to show, and must not make the folder invalid
        const type = SHOT_TYPES[seg.split('.').pop()!.toLowerCase()];
        const head = Buffer.alloc(12), fd = openSync(abs, 'r');
        try { readSync(fd, head, 0, 12, 0); } finally { closeSync(fd); }
        if (!MAGIC[type](head)) return { warn: 'content does not match its extension' };
        // A file the program runs or reads as an argument must stay in the hash.
        const c = isObj(raw) && isObj(raw.cancel) ? raw.cancel : {};
        if (isObj(raw) && [raw.command, raw.args, c.command, c.args].flatMap((l) => (Array.isArray(l) ? l : [])).some((e) => typeof e === 'string' && !isAbsolute(e) && resolve(dir, e) === resolve(abs))) return { warn: 'is used by command or args (not allowed)' };
        return { rel: s.rel, abs, type, size: st.size };
      }
      if (!st.isDirectory()) return { warn: 'is not inside a folder' };
    }
  } catch { return { warn: 'file not found' }; }
  return { warn: 'file not found' };
}
// manifest.json as hashed: without the `screenshot` member (the picture file itself is hashed). Text without that member is hashed as is.
function manifestForHash(text: string): string {
  let o: unknown;
  try { o = JSON.parse(text); } catch { return text; }
  if (!isObj(o) || !('screenshot' in o)) return text;
  const { screenshot: _s, ...rest } = o, want = JSON.stringify(rest);
  const member = '"screenshot"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"';
  for (const re of [new RegExp(`\\s*,\\s*${member}`), new RegExp(`${member}\\s*,\\s*`), new RegExp(member)]) {
    const t = text.replace(re, '');
    try { if (JSON.stringify(JSON.parse(t)) === want) return t; } catch {}
  }
  return want;
}

// An id is valid when the default rule and the manifest rule both match: the manifest can only narrow.
export function idOk(m: Pick<RunnerManifest, 'idPattern'>, id: unknown): id is string {
  return typeof id === 'string' && DEFAULT_ID_RE.test(id) && new RegExp(m.idPattern).test(id);
}

// Sorted `path NUL size NUL sha256(file)` over every file; only plain files and folders, within the size limits.
export function hashFolder(dir: string, label = 'runner source folder'): { sha256: string; files: FileInfo[] } {
  const files: FileInfo[] = [];
  let total = 0, mtext: string | undefined, skip: string | undefined;
  try {
    const raw = JSON.parse(mtext = readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const c = checkScreenshot(dir, raw);
    if (c && 'exclude' in c) skip = c.exclude;
  } catch {}
  const walk = (abs: string, rel: string) => {
    for (const e of readdirSync(abs).sort()) {
      const p = join(abs, e), r = rel ? `${rel}/${e}` : e, st = lstatSync(p);
      if (st.isSymbolicLink()) throw new Error(`${label}: ${r} is a symlink (not allowed)`);
      if (st.isDirectory()) {
        // Python bytecode caches are invisible to the hash and the file list: a collector or runner poll may write them at any time, so they must never void an approval.
        if (e === '__pycache__') continue;
        if (BANNED_DIRS.has(e)) throw new Error(`${label}: ${r} is not allowed (dependencies come from a tool cache, e.g. uv run --with)`);
        walk(p, r);
      } else if (st.isFile()) {
        if (e.endsWith('.pyc')) continue; // same rule for a stray bytecode file outside a __pycache__ folder
        // The screenshot file stays in the hash (approved code may read it), but an oversize one only needs hashing, not the 1 MB folder limit.
        if (r === skip) { files.push({ path: r, size: st.size, sha256: shaFile(p) }); continue; }
        if (files.length >= limits().maxFolderFiles) throw new Error(`${label}: more than ${limits().maxFolderFiles} files`);
        total += st.size;
        if (total > limits().maxFolderBytes) throw new Error(`${label}: more than ${sizeText(limits().maxFolderBytes)}`);
        if (r === 'manifest.json' && mtext !== undefined) { const t = manifestForHash(mtext); files.push({ path: r, size: Buffer.byteLength(t), sha256: sha(t) }); } else files.push({ path: r, size: st.size, sha256: sha(readFileSync(p)) });
      } else throw new Error(`${label}: ${r} is not a plain file`);
    }
  };
  if (lstatSync(dir).isSymbolicLink()) throw new Error(`${label}: the folder itself is a symlink (not allowed)`);
  walk(dir, '');
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { sha256: sha(files.map((f) => `${f.path}\0${f.size}\0${f.sha256}`).join('\n')), files };
}

// realpath of the deepest existing ancestor plus the rest, so a path that does not exist yet still resolves through symlinked parents.
function real(p: string): string {
  const abs = resolve(p), rest: string[] = [];
  for (let cur = abs; ; cur = dirname(cur)) {
    try { return join(realpathSync(cur), ...rest.reverse()); } catch { rest.push(basename(cur)); }
    if (dirname(cur) === cur) return abs;
  }
}
export const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
const insideAny = (child: string, parents: string[]) => parents.some((p) => inside(child, real(p)));

// Entries of command and args that name a file in the runner source folder (relative, existing), resolved to absolute paths.
export function folderFiles(folder: string, m: Pick<Manifest, 'command' | 'args'>): string[] {
  return [...m.command, ...m.args].filter((e) => !isAbsolute(e) && !e.startsWith('-') && existsSync(join(folder, e)) && lstatSync(join(folder, e)).isFile()).map((e) => join(folder, e));
}

// Location rules (after realpath): folder, relative command files, absolute command entries and absolute env.set values outside notes, project folders, worktrees and workspaces;
// cwd outside notes, worktrees and $DATA. A cwd inside a project folder is allowed with a warning. Returns warnings; throws on a violation.
export function checkLocations(folder: string, m: SourceManifest, loc: Locations, label = 'runner source folder'): string[] {
  const data = real(loc.data), warnings: string[] = [];
  const barred = [...loc.notes, ...loc.projects, join(data, 'worktrees'), join(data, 'workspaces')];
  const OUTSIDE = 'a path outside notes folders, project folders and Jarvis worktrees';
  const f = real(folder);
  if (insideAny(f, barred)) throw new ManifestError([`${label}: ${f} is inside a notes folder, a project folder or a Jarvis worktree (agents may edit it). Allowed: ${OUTSIDE}.`]);
  const c = m.cancel;
  for (const [path, list] of [[['command'], m.command], [['args'], m.args], [['cancel', 'command'], c?.command ?? []], [['cancel', 'args'], c?.args ?? []]] as const) for (let e of list) {
    if (path.at(-1) === 'args' && e.startsWith('-')) { e = e.slice(e.indexOf('=') + 1); if (e.startsWith('-') || !isAbsolute(e)) continue; } // --opt=/abs/path: check the path
    if (!isAbsolute(e)) {
      const p = real(join(f, e));
      if (e.includes('/') && !inside(p, f)) throw new ManifestError([msg([...path], `has the entry "${e}", which leaves the ${label}`, 'entries that stay inside this folder')]);
    } else if (insideAny(real(e), barred)) throw new ManifestError([msg([...path], `has the entry ${e}, which is inside a notes folder, a project folder or a Jarvis worktree`, OUTSIDE)]);
  }
  for (const [k, v] of Object.entries(m.env.set)) {
    const lit = v.split('{')[0]; // literal prefix before a {id} placeholder
    if (isAbsolute(lit) && insideAny(real(lit), barred)) throw new ManifestError([msg(['env', 'set'], `holds ${k} = ${v}, a path inside a notes folder, a project folder or a Jarvis worktree; compute the path inside the script`, OUTSIDE)]);
  }
  if (m.cwd !== null) {
    const c = real(isAbsolute(m.cwd) ? m.cwd : join(f, m.cwd));
    if (insideAny(c, loc.notes) || inside(c, join(data, 'worktrees')) || inside(c, data)) throw new ManifestError([msg(['cwd'], `is ${c}, a notes folder, a worktree or inside Jarvis's data folder`, 'a folder outside notes folders, worktrees and the Jarvis data folder')]);
    if (insideAny(c, loc.projects)) warnings.push(`runs inside ${c}, which agents may edit`);
  }
  return warnings;
}

// Reads and validates a folder of any source kind: manifest (through `validate`), hash and file rules, and (when `loc` is given) the location rules.
// `label` names the kind in every error ("metric collector files changed" and the like).
export function loadSource<M extends SourceManifest>(folder: string, validate: (raw: unknown, name?: string) => { manifest: M; warnings: string[] }, opts: { loc?: Locations; name?: string } = {}, label = 'runner source'): Loaded<M> {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')); } catch (e) { throw new Error(`manifest.json: ${(e as Error).message}`); }
  const { manifest, warnings } = validate(raw, opts.name);
  // A command or args entry that resolves to a Python bytecode file would run code the folder hash never covers (hashFolder skips it), so it is refused.
  for (const e of [...manifest.command, ...manifest.args, ...(manifest.cancel ? [...manifest.cancel.command, ...manifest.cancel.args] : [])]) {
    if (typeof e !== 'string' || isAbsolute(e) || e.startsWith('-')) continue;
    const p = join(folder, e);
    if (!existsSync(p) || !lstatSync(p).isFile()) continue;
    const segs = e.split('/');
    if (segs.at(-1)!.endsWith('.pyc') || segs.includes('__pycache__')) throw new Error(`manifest.json: command or args points at "${e}", a Python bytecode file the approval hash never covers. Allowed: a file the folder hash covers.`);
  }
  const { sha256, files } = hashFolder(folder, `${label} folder`);
  if (opts.loc) warnings.push(...checkLocations(folder, manifest, opts.loc, `${label} folder`));
  return { folder: real(folder), manifest, sha256, files, warnings };
}

// Reads and validates a runner source folder: like loadSource, plus the screenshot check on disk (a bad screenshot is dropped with a warning, never fatal).
export function loadRunnerSource(folder: string, opts: { loc?: Locations; name?: string } = {}): Loaded {
  return loadSource(folder, (raw, name) => {
    const { manifest, warnings } = validateManifest(raw, name);
    if (manifest.screenshot) {
      const c = checkScreenshot(folder, raw);
      if (c && 'warn' in c) { delete manifest.screenshot; warnings.push(`manifest: screenshot ignored (${c.warn})`); }
    }
    return { manifest, warnings };
  }, opts);
}

const writeJson = (file: string, v: unknown) => {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n');
  renameSync(tmp, file);
};

// The data files of a registry, as names under its data dir. Runner sources keep the historic names; a metric collector registry names its own.
export type RegistryFiles = { approvals: string; staging: string; old: string };
export type RegistryOpts<M extends SourceManifest = RunnerManifest> = {
  data: string; dir?: string; locations: () => Locations;
  files?: Partial<RegistryFiles>; // default: the runner source names (runner-sources.json, runner-source-staging, runner-source-old)
  load?: (folder: string, opts?: { loc?: Locations; name?: string }) => Loaded<M>; // default: loadRunnerSource
  // The hash strategy of the registry: what a staged copy is compared with and what an approval record pins.
  // Default: hashFolder (the whole folder). A kind that pins something narrower passes its own here.
  hash?: (dir: string) => { sha256: string; files: FileInfo[] };
  label?: string; // names the kind in every error; default: 'runner source'
  // Test hook: called between the steps of an install; throw to simulate a crash.
  onStep?: (step: 'copied' | 'backed-up' | 'moved-old' | 'swapped' | 'recorded') => void;
};

// The registry of one source kind: approval records, staging and the folder it installs into. Runner sources and metric collectors each hold one.
export interface Registry<M extends SourceManifest = RunnerManifest> {
  dir: string;
  folderOf: (name: string) => string;
  list(): SourceInfo<M>[];
  info(name: string): SourceInfo<M>;
  use(name: string): Loaded<M>;
  stage(src: string, check?: (l: Loaded<M>) => void): Loaded<M> & { stagingDir: string };
  reject(name: string, hash: string): void;
  approve(name: string, hash: string): Approval;
  hash(dir: string): { sha256: string; files: FileInfo[] };
  approvals(): Record<string, Approval>;
  recover(): void;
  stagingDir(name: string, hash: string): string;
}

export function createRegistry<M extends SourceManifest = RunnerManifest>(o: RegistryOpts<M>): Registry<M> {
  const dir = o.dir ?? runnerSourcesDir();
  const folderOf = (name: string) => join(dir, name);
  const label = o.label ?? 'runner source';
  const f = { approvals: 'runner-sources.json', staging: 'runner-source-staging', old: 'runner-source-old', ...o.files };
  const file = join(o.data, f.approvals), staging = join(o.data, f.staging), old = join(o.data, f.old);
  const load = o.load ?? (loadRunnerSource as unknown as (folder: string, opts?: { loc?: Locations; name?: string }) => Loaded<M>);
  const hashOf = o.hash ?? ((d: string) => hashFolder(d, `${label} folder`));
  const step = o.onStep ?? (() => {});
  const approvals = (): Record<string, Approval> => {
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch { return {}; }
    try { const v = JSON.parse(text); if (isObj(v)) return v as Record<string, Approval>; } catch {}
    try { renameSync(file, `${file}.bad`); } catch {} // keep the unreadable file, never silently drop approvals
    return {};
  };

  // A crash during an install leaves `.prev-<name>` (the old version) with no live folder: put it back.
  function recover() {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e);
      if (e.startsWith('.prev-')) {
        if (existsSync(join(dir, e.slice(6)))) rmSync(p, { recursive: true, force: true });
        else renameSync(p, join(dir, e.slice(6)));
      } else if (e.startsWith('.new-')) rmSync(p, { recursive: true, force: true });
    }
  }
  recover();

  function info(name: string): SourceInfo<M> {
    const folder = folderOf(name);
    try {
      const l = load(folder, { loc: o.locations(), name });
      const ap = approvals()[name];
      return { name, folder: l.folder, manifest: l.manifest, sha256: l.sha256, warnings: l.warnings, state: !ap ? 'unapproved' : ap.sha256 === l.sha256 ? 'approved' : 'changed' };
    } catch (e) {
      return { name, folder, state: 'invalid', error: (e as Error).message };
    }
  }
  const list = (): SourceInfo<M>[] => {
    const names = new Set<string>();
    try { for (const n of readdirSync(dir)) if (NAME_RE.test(n) && lstatSync(join(dir, n)).isDirectory()) names.add(n); } catch {}
    return [...names].sort().map(info);
  };

  // The folder to run: only when approved and byte-identical to what was approved; otherwise throws with the reason.
  function use(name: string): Loaded<M> {
    if (!NAME_RE.test(name) || !existsSync(folderOf(name))) throw new Error(`unknown ${label} "${name}"`);
    const i = info(name);
    if (i.state === 'invalid') throw new Error(`${label} ${name} is invalid: ${i.error}`);
    if (i.state === 'unapproved') throw new Error(`${label} ${name} is not approved`);
    if (i.state === 'changed') throw new Error(`${label} files changed, approve again`);
    return load(i.folder, { loc: o.locations(), name });
  }

  // Copies a draft into staging (the user approves exactly this copy; `check` may throw to refuse it first). Refuses a draft in a notes folder. Runs nothing.
  function stage(src: string, check?: (l: Loaded<M>) => void): Loaded<M> & { stagingDir: string } {
    const s = real(src);
    if (!existsSync(s) || !lstatSync(s).isDirectory()) throw new Error(`${src} is not a folder`);
    if (insideAny(s, o.locations().notes)) throw new Error(`the ${label} draft is inside a notes folder; build it elsewhere (agents may edit notes)`);
    const l = load(s);
    check?.(l); // before staging is touched: a refused draft must not replace or delete a staged copy
    const stagingDir = join(staging, `${l.manifest.name}-${l.sha256.slice(0, 16)}`);
    mkdirSync(staging, { recursive: true });
    rmSync(stagingDir, { recursive: true, force: true });
    cpSync(s, stagingDir, { recursive: true });
    if (hashOf(stagingDir).sha256 !== l.sha256) { rmSync(stagingDir, { recursive: true, force: true }); throw new Error('the draft changed while it was copied; try again'); }
    return { ...l, stagingDir };
  }
  const reject = (name: string, hash: string) => rmSync(join(staging, `${name}-${hash.slice(0, 16)}`), { recursive: true, force: true });

  // Installs the staged copy (or records a hand-placed folder) after re-hashing it; a stale hash fails. The old version goes to the registry's `old` folder.
  function approve(name: string, hash: string): Approval {
    if (!NAME_RE.test(name)) throw new Error(`unknown ${label} "${name}"`);
    const target = join(dir, name), cur = folderOf(name), staged = join(staging, `${name}-${hash.slice(0, 16)}`);
    let src: string;
    if (existsSync(staged)) {
      const h = hashOf(staged);
      if (h.sha256 !== hash) throw new Error('stale: the staged copy no longer matches the hash that was shown');
      src = staged;
    } else if (existsSync(cur) && hashOf(cur).sha256 === hash) src = cur;
    else throw new Error(`stale: nothing matches the hash that was shown; propose or place the ${label} again`);
    const l = load(src, { name });
    mkdirSync(dir, { recursive: true });
    checkLocations(target, l.manifest, o.locations(), `${label} folder`);
    if (src === staged) {
      const tmp = join(dir, `.new-${name}-${randomBytes(4).toString('hex')}`), prev = join(dir, `.prev-${name}`);
      cpSync(src, tmp, { recursive: true });
      step('copied');
      if (hashOf(tmp).sha256 !== hash) { rmSync(tmp, { recursive: true, force: true }); throw new Error('stale: the copy does not match the hash'); }
      if (existsSync(target)) {
        mkdirSync(old, { recursive: true });
        const day = new Date().toISOString().slice(0, 10);
        let bak = join(old, `${name}-${day}`);
        for (let n = 2; existsSync(bak); n++) bak = join(old, `${name}-${day}-${n}`);
        cpSync(target, bak, { recursive: true });
        step('backed-up');
        rmSync(prev, { recursive: true, force: true });
        renameSync(target, prev);
        step('moved-old');
      }
      renameSync(tmp, target);
      step('swapped');
      rmSync(prev, { recursive: true, force: true });
      rmSync(staged, { recursive: true, force: true });
    }
    mkdirSync(o.data, { recursive: true });
    const rec: Approval = { sha256: hash, approvedAt: new Date().toISOString(), files: l.files, manifestVersion: (l.manifest as unknown as { schema: number }).schema };
    writeJson(file, { ...approvals(), [name]: rec });
    step('recorded');
    return rec;
  }

  const stagingDir = (name: string, hash: string) => join(staging, `${name}-${hash.slice(0, 16)}`);
  return { dir, folderOf, list, info, use, stage, reject, approve, approvals, recover, stagingDir, hash: hashOf };
}
