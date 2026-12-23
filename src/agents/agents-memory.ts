// Tiered agent memory foundation: where an agent's auto-memory lives (global, project, workspace, task),
// which memory trees a running agent must not write into, and the promote/remove operations the arbiter calls.
// A leaf module: only node builtins and the flag resolver, no SDK and no agents.ts dependency.
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { resolveFlag } from '../server/env-flag.ts';

// The agent shape this module needs; agents.ts adapts its own type to it, keeping this file leaf.
export type MemoryAgent = { memoryTask?: string; repo?: string };

// Default ON: an unset or unknown JARVIS_MEMORY means memory stays on, only a clean `0` turns it off.
export const memoryOn = (): boolean => {
  const f = resolveFlag('JARVIS_MEMORY');
  return f.source === 'default' ? true : f.enabled;
};

export const TASK_SLUG_RE = /^[a-z0-9-]{1,40}$/;

export function normalizeTaskSlug(raw: string): string {
  const slug = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!TASK_SLUG_RE.test(slug)) throw new Error(`task slug "${raw}" normalizes to "${slug}", which is not a valid task slug`);
  return slug;
}

// One key per real checkout: the repo basename plus a hash of the resolved path, so two spellings (or a symlink)
// of the same repo share memory and sibling repos with the same name do not collide. A gone repo must not throw.
export function projectKeyOf(repo: string): string {
  let real = resolve(repo);
  try { real = realpathSync(repo); } catch { /* the repo may be gone: key the spelling instead */ }
  let slug = basename(real).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!TASK_SLUG_RE.test(slug)) slug = 'repo';
  return `${slug}-${createHash('sha256').update(real).digest('hex').slice(0, 8)}`;
}

export function globalMemoryDir(): string {
  return join(homedir(), '.claude', 'jarvis-memory', 'global');
}

export function projectMemoryDir(data: string, repo: string): string {
  return join(data, 'memory', 'projects', projectKeyOf(repo));
}

export function workspaceMemoryDir(data: string, ws: string): string {
  return join(data, 'workspaces', ws, 'memory');
}

export function taskMemoryDir(data: string, ws: string, slug: string): string {
  if (!TASK_SLUG_RE.test(slug)) throw new Error(`task slug "${slug}" is not valid (lowercase letters, digits and dashes, at most 40 chars)`);
  return join(data, 'workspaces', ws, 'memory-tasks', slug);
}

// Resolution order, final: an explicit task dir beats a repo's project dir beats the plain workspace dir. undefined when memory is off.
export function memoryDirOf(agent: MemoryAgent, data: string, ws: string): string | undefined {
  if (!memoryOn()) return;
  if (agent.memoryTask) return taskMemoryDir(data, ws, agent.memoryTask);
  if (agent.repo) return projectMemoryDir(data, agent.repo);
  return workspaceMemoryDir(data, ws);
}

export function memorySettings(agent: MemoryAgent, data: string, ws: string): { autoMemoryEnabled: true; autoMemoryDirectory: string } | undefined {
  const dir = memoryDirOf(agent, data, ws);
  if (dir === undefined) return;
  return { autoMemoryEnabled: true, autoMemoryDirectory: dir };
}

// Probes (no own memory) never keep memory: on, memory runs but stays disabled for the probe; off, no setting at all.
export function probeMemorySettings(): Record<string, never> | { autoMemoryEnabled: false } {
  return memoryOn() ? { autoMemoryEnabled: false } : {};
}

// Every memory dir that exists right now and is not the agent's own. The global dir is always listed (existing or not):
// agents must know it exists even before their first write creates it. Dirs that vanish mid-run are skipped.
export function foreignMemoryDirs(data: string, own?: string): string[] {
  const out = new Set<string>([globalMemoryDir()]);
  const add = (d: string) => { try { lstatSync(d); out.add(d); } catch { /* gone mid-run: skip */ } };
  const list = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };
  const projects = join(data, 'memory', 'projects');
  for (const p of list(projects)) add(join(projects, p));
  const workspaces = join(data, 'workspaces');
  for (const wid of list(workspaces)) {
    const memory = join(workspaces, wid, 'memory');
    add(memory);
    const tasks = join(workspaces, wid, 'memory-tasks');
    for (const t of list(tasks)) add(join(tasks, t));
  }
  if (own !== undefined) out.delete(own);
  return [...out].sort();
}

// Permissions.deny rules riding in the agent settings; the live canUseTool guard (foreignMemoryWrite) is separate.
// The `//` prefix keeps the rule path absolute from filesystem root under Claude Code's gitignore-style matching.
// The caller (foreignMemoryDirs) already excluded the agent's own dir; only file-targeting spellings exist here:
// Write, Edit and NotebookEdit always name a file, so a bare dir rule could never match.
export function memoryDenyRules(others: string[]): string[] {
  return [...new Set(others)].sort().flatMap((d) => {
    const p = `//${d.replace(/^\//, '')}`;
    return [`Write(${p}/**)`, `Edit(${p}/**)`, `NotebookEdit(${p}/**)`];
  });
}

const inside = (p: string, d: string): boolean => p === d || p.startsWith(d + sep);

// True when the write target belongs to a memory tree that is not the agent's own. Pure path logic: nothing on disk is read.
export function foreignMemoryWrite(target: string, own: string | undefined, data: string): boolean {
  if (!target) return false;
  const p = resolve(target);
  if (own !== undefined && inside(p, own)) return false;
  if (inside(p, globalMemoryDir())) return true;
  if (inside(p, join(data, 'memory', 'projects'))) return true;
  const workspaces = join(data, 'workspaces');
  if (inside(p, workspaces) && p !== workspaces) {
    const rest = p.slice(workspaces.length + 1).split(sep);
    if (rest.length >= 2 && (rest[1] === 'memory' || rest[1] === 'memory-tasks')) return true;
  }
  return false;
}

export const GLOBAL_MEMORY_CAP = 4096;

// The global index block prepended to a task brief: rules that outlive projects and workspaces; the arbiter
// distributes what a task needs into its brief. The caller passes '' when no file exists, so empty text means no block.
// Over the cap the newest lines win: the oldest are cut, so a fresh promote always stays visible.
export function globalMemorySection(text: string): string {
  if (!memoryOn() || !text.trim()) return '';
  let body = text;
  if (text.length > GLOBAL_MEMORY_CAP) {
    let tail = text.slice(text.length - GLOBAL_MEMORY_CAP);
    const nl = tail.indexOf('\n');
    if (nl >= 0) tail = tail.slice(nl + 1); // never start the block mid-line
    body = `${tail}\n(oldest cut, the newest ${GLOBAL_MEMORY_CAP} chars kept)`;
  }
  return `\n\n# Global memory index\n${body}`;
}

// Clear secret shapes only: a file that mentions the word password in prose stays promotable, a real key does not.
const SECRET_SHAPES: [RegExp, string][] = [
  [/-----BEGIN[^\n]*PRIVATE KEY-----/, 'a private key block'], // a PEM or OpenSSH key header
  [/sk-[A-Za-z0-9_-]{16,}/, 'an API token'], // the common sk- bearer token shape
  [/AKIA[0-9A-Z]{16}/, 'an AWS access key id'], // AKIA keys
  [/AIza[0-9A-Za-z_-]{30,}/, 'a Google API key'], // a Google API key
  [/gsk_[A-Za-z0-9]{20,}/, 'a Groq API token'], // a Groq API key
  [/ghp_[A-Za-z0-9]{20,}/, 'a GitHub token'], // a GitHub personal access token
  [/gh[ou]_[A-Za-z0-9]{16,}/, 'a GitHub token'], // a GitHub oauth or user token
  [/glpat-[A-Za-z0-9_-]{20,}/, 'a GitLab token'], // a GitLab personal access token
  [/npm_[A-Za-z0-9]{20,}/, 'an npm token'], // an npm access token
  [/xox[bp]-[A-Za-z0-9]{16,}/, 'a Slack token'], // a Slack bot or user token
  [/(?:api[_-]?key|apikey|password|passwd|secret|token)\s*[=:]\s*["']?[^\s"']{12,}["']?/, 'a credential assignment'], // key = value, quoted or not, with a long opaque value
];

const PROMOTE_MAX_BYTES = 32 * 1024;
let tmpCounter = 0;

// Copy-style write: a temp file in the target dir renamed onto the final name, so a reader never sees a half-written file.
function atomicWrite(finalPath: string, content: string | Buffer): void {
  const tmp = join(dirname(finalPath), `.tmp-${process.pid}-${tmpCounter++}`);
  writeFileSync(tmp, content);
  renameSync(tmp, finalPath);
}

// A tier's MEMORY.md has two jarvis-side writers: two arbiters promoting into the same tier at once. Every promote
// takes this lock around its read-modify-write of the index; the write itself is the atomic rename above. The SDK's
// own auto-memory writer takes no lock (documented seam: against it last-writer-wins remains, this lock serializes
// jarvis-side writers only).
const LOCK_STALE_MS = 10_000; // a lock older than this is a crashed writer's leftover and gets taken over
const LOCK_WAIT_MS = 15_000; // the total wait before giving up; longer than LOCK_STALE_MS so a takeover is reachable
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function withIndexLock(indexPath: string, mutate: () => void): void {
  const lockPath = `${indexPath}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { closeSync(openSync(lockPath, 'wx')); break; } // O_EXCL create: the file existing is the lock
    catch {
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { try { unlinkSync(lockPath); } catch { /* another writer took it over first */ } }
      } catch { /* the lock vanished: retry the create at once */ }
      if (Date.now() > deadline) throw new Error('memory promote: the MEMORY.md lock never cleared');
      sleepSync(50);
    }
  }
  try { mutate(); } finally { try { unlinkSync(lockPath); } catch { /* already gone */ } }
}

// Promotes a memory file into another tier (copy, the source stays). Updates the target tier's MEMORY.md index
// idempotently: the line for this name is replaced, not duplicated.
export function promoteMemory(
  file: string,
  to: 'global' | 'project' | 'workspace',
  opts: { name?: string; summary?: string },
  dirs: { global: string; project?: string; workspace: string },
): { target: string; name: string } {
  if (!isAbsolute(file)) throw new Error(`memory promote: "${file}" is not an absolute path`);
  let st;
  try { st = statSync(file); } catch { throw new Error(`memory promote: "${file}" does not exist`); }
  if (!st.isFile()) throw new Error(`memory promote: "${file}" is not a regular file`);
  if (!file.endsWith('.md')) throw new Error(`memory promote: "${file}" is not a markdown file`);
  if (st.size > PROMOTE_MAX_BYTES) throw new Error(`memory promote: "${file}" is ${st.size} bytes, over the ${PROMOTE_MAX_BYTES} limit`);
  if (to !== 'global' && to !== 'project' && to !== 'workspace') throw new Error(`memory promote: unknown tier "${to}"`);
  const dir = dirs[to];
  if (dir === undefined) throw new Error('memory promote: this workspace has no project');
  let name = basename(file);
  if (opts.name !== undefined) name = opts.name;
  // Both checks run on the final name whatever its origin: a source file literally named MEMORY.md is just as
  // refused as an explicit name would be, and the default name must meet the same shape as a given one.
  if (name === 'MEMORY.md') throw new Error('memory promote: "MEMORY.md" is the index name and cannot be a memory file name');
  if (!/^[a-z0-9-]+\.md$/.test(name)) throw new Error(`memory promote: name "${name}" must match /^[a-z0-9-]+\\.md$/`);
  const content = readFileSync(file, 'utf8');
  for (const [re, what] of SECRET_SHAPES) {
    if (re.test(content)) throw new Error(`memory promote: "${file}" looks like it contains ${what}`);
  }
  mkdirSync(dir, { recursive: true });
  const target = join(dir, name);
  atomicWrite(target, readFileSync(file));
  const stem = name.slice(0, -3);
  const line = opts.summary ? `- [${stem}](${name}) - ${opts.summary}` : `- [${stem}](${name})`;
  const indexPath = join(dir, 'MEMORY.md');
  withIndexLock(indexPath, () => {
    let index = '';
    try { index = readFileSync(indexPath, 'utf8'); } catch { /* created below */ }
    const lines = index.split('\n');
    const at = lines.findIndex((l) => l.includes(`](${name})`));
    if (at >= 0) {
      lines[at] = line;
      atomicWrite(indexPath, lines.join('\n'));
    } else {
      const base = index && !index.endsWith('\n') ? `${index}\n` : index;
      atomicWrite(indexPath, `${base}${line}\n`);
    }
  });
  return { target, name };
}

// Removes one task's memory dir and returns the files it held, relative to that dir in posix style. Nothing outside it is touched.
export function taskRemove(data: string, ws: string, slug: string): { removed: string[] } {
  // Spawn normalizes before use ("Fix Login!" becomes fix-login), so the remove accepts the raw spelling too:
  // it normalizes the same way; normalizeTaskSlug refuses input that normalizes to nothing usable (empty).
  const norm = normalizeTaskSlug(slug);
  const dir = taskMemoryDir(data, ws, norm);
  try { lstatSync(dir); } catch { throw new Error(`task memory remove: no task memory dir for "${slug}"`); }
  const removed: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), r);
      else removed.push(r);
    }
  };
  walk(dir, '');
  rmSync(dir, { recursive: true });
  removed.sort();
  return { removed };
}

// Removal stays allowed while live agents hold the slug (the user decided against refusing); the result carries this
// warning line so the arbiter knows the folder may come back. Live means running or waiting: both will write again.
export function liveTaskWarning(agents: { id: string; status: string; memoryTask?: string }[], slug: string): string | undefined {
  const live = agents.filter((a) => a.memoryTask === slug && (a.status === 'running' || a.status === 'waiting')).map((a) => a.id);
  return live.length ? `live agent(s) still hold this task memory: ${live.join(', ')}. A live agent may recreate the folder on its next auto-memory write; stop them first for a clean removal.` : undefined;
}
