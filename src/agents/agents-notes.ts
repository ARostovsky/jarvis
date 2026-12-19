import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { appendFileSync, closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstat as lstatP, readdir as readdirP } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { DATA_DIR } from '../server/local-file.ts';
import { journalKey, idSuffix } from '../server/slug.ts';
import { logLine } from '../server/perf.ts';
import { readJson, git, gitA, execFileP, exists } from './agents-types.ts';

const DATA = DATA_DIR;
const NOTES_OWNER = join(DATA, 'notes-owner.json');

// Live workspace ids, for journal attribution; agents.ts points this at its registry (the registry itself stays there). Until then no key has an owner, so a claim falls back to the writer.
export const journalIds = { live: (): string[] => [] };

// Every notes folder is its own repo with a real .git inside it (a VCS root for the user's IDE): a parent repo, home included, never collects notes commits.
// Agents can write that .git, so the server's git runs with hooks and fsmonitor off. shortcut: other repo config (filter drivers, include.path, gpg.program) is still read; move to a git dir outside the folder if agents must be fully untrusted.
const NOTES_GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false'];

// Git options for notes. Runs a plain `git init` unless the folder is itself the toplevel of a repo (real paths compared).
function notesGit(notes: string): string[] {
  const real = realpathSync(notes);
  let top = '';
  try { top = realpathSync(git(notes, ...NOTES_GIT_SAFE, 'rev-parse', '--show-toplevel').trim()); } catch {} // no repo
  if (top !== real) git(notes, 'init', '-q');
  return NOTES_GIT_SAFE;
}

// Async twin of notesGit: keep in step.
async function notesGitA(notes: string): Promise<string[]> {
  const real = realpathSync(notes);
  let top = '';
  try { top = realpathSync((await gitA(notes, ...NOTES_GIT_SAFE, 'rev-parse', '--show-toplevel')).trim()); } catch {} // no repo
  if (top !== real) await gitA(notes, 'init', '-q');
  return NOTES_GIT_SAFE;
}

// git checks an embedded repo by running git status inside it, with that repo's own (agent-written) config, so commits leave them out.
// A hand walk: readdirSync's recursive mode follows symlinks, and a link to / would stall the server.
const embeddedRepos = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (!e.isDirectory() || e.name === '.git' ? [] : existsSync(join(dir, e.name, '.git')) ? [join(dir, e.name)] : embeddedRepos(join(dir, e.name))));

// Async twin of embeddedRepos: keep in step.
const embeddedReposA = async (dir: string): Promise<string[]> =>
  (await Promise.all((await readdirP(dir, { withFileTypes: true })).map(async (e) => (!e.isDirectory() || e.name === '.git' ? [] : (await exists(join(dir, e.name, '.git'))) ? [join(dir, e.name)] : embeddedReposA(join(dir, e.name)))))).flat();

// Creates the notes folder and gives it its own git repo unless it has one (an enclosing repo is never used).
// Home or a folder above it would give every agent write access to all of home and commit it: refused.
export function prepareNotes(notes: string) {
  if (!relative(notes, homedir()).startsWith('..')) throw new Error(`notes folder must not be your home folder or contain it: ${notes}`);
  mkdirSync(notes, { recursive: true });
  try {
    notesGit(notes);
  } catch (e) {
    console.warn(`notes: git init failed in ${notes}: ${(e as Error).message}`);
  }
}

// Who changed each notes file last (absolute path -> workspace id), so a workspace commits only what its own arbiter changed in a shared folder.
// Write/Edit/NotebookEdit name their file; a Bash call is diffed against a snapshot taken when it starts, so a mv lands in one commit, as a move.
const notesOwner = new Map<string, { ws: string; n: number }>();
let notesSeq = 0;

// Claims are kept in notes-owner.json (tmp file + rename), so a restart does not leave files uncommitted for good.
function saveNotesOwner() {
  try { // non-critical: never fail the caller
    mkdirSync(DATA, { recursive: true });
    writeFileSync(NOTES_OWNER + '.tmp', JSON.stringify([...notesOwner].map(([file, o]) => [file, o.ws])));
    renameSync(NOTES_OWNER + '.tmp', NOTES_OWNER);
  } catch (e) {
    console.warn(`notes: cannot save ${NOTES_OWNER}: ${(e as Error).message}`);
  }
}

try {
  for (const [file, ws] of readJson(NOTES_OWNER) as [string, string][]) if (typeof file === 'string' && typeof ws === 'string') notesOwner.set(file, { ws, n: ++notesSeq });
} catch {} // missing or damaged: no claims
// The arbiter's one-line summary of this turn's notes changes (workspace id -> subject), set by notes_message and used then cleared by the next notes commit.
export const notesMessages = new Map<string, string>();
// One line, at most 100 chars, no leading or trailing blanks: it goes straight into git commit -m.
export const oneLine = (s: string, max = 100) => (s.trim().split(/\r?\n/)[0] ?? '').trim().slice(0, max).trim();

// Subject when the arbiter wrote no message: the changed files, journal files folded into "journal", a count when there are many.
function fallbackSubject(paths: string[]) {
  const names = [...new Set(paths.map((p) => (p.startsWith('journal/') ? 'journal' : p.startsWith('workspaces/') ? 'workspace notes' : p)))];
  return names.length > 3 ? `Update ${names.length} notes files` : `Update ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}`;
}
// after: a Bash diff leaves a file to another workspace that named it in a Write or Edit during the call. A journal belongs to the workspace it is named after.
function claim(notes: string, ws: string, file: string, after = Infinity) {
  const rel = relative(notes, file);
  if (!rel || rel.startsWith('..')) return;
  if (basename(file).startsWith('.merge-')) return; // a journal merge in flight: never attributed, never committed
  const o = notesOwner.get(file);
  if (o && o.ws !== ws && o.n > after) return;
  const key = /^journal\/\d{4}-\d{2}-\d{2}-([^/]+)\.md$/.exec(rel)?.[1];
  notesOwner.set(file, { ws: (key && journalOwner(key)) || ws, n: ++notesSeq });
}

// The workspace a journal key belongs to: the id itself (journals from before keys followed renames), else the one whose id ends with the key's `-xxxx` suffix, whatever name the key was made from; a key of any other shape (a user's own file) belongs to nobody.
// Only workspaces in the registry count: the journal of an archived workspace has no owner here, so a claim falls back to the workspace that wrote it (before, the owner was the id in the file name) and syncJournals leaves it alone until the workspace is restored.
function journalOwner(key: string) {
  const ids = journalIds.live();
  if (ids.includes(key)) return key;
  const s = /-[a-z0-9]{4}$/.exec(key)?.[0];
  return s ? ids.find((id) => id.endsWith(s)) : undefined;
}
// What is appended of a stale rewrite `add` to `old`: whole lines only, after the lines both start with. A rewrite from memory plus a new line adds only the new line.
// shortcut: only the common leading lines are dropped; a rewrite that changes an early line is appended in full after it, so some text repeats (never lost).
function newLines(old: string, add: string) {
  const nl = (x: string) => (x && !x.endsWith('\n') ? `${x}\n` : x);
  const a = nl(add), o = nl(old);
  let p = 0;
  while (p < a.length && p < o.length && a[p] === o[p]) p++;
  return a.slice(p ? a.lastIndexOf('\n', p - 1) + 1 : 0);
}
// Agents write the notes folder, so a symlink or hard link there must never make the server read or write outside it. Opens a plain file without following a symlink and checks the open fd (not the path, which could be swapped meanwhile); undefined for anything else.
// O_NONBLOCK: a FIFO planted there must not block the server.
function openPlain(p: string, flags: number) {
  let fd: number;
  try { fd = openSync(p, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return undefined; }
  try {
    const st = fstatSync(fd);
    if (st.isFile() && st.nlink <= 1) return fd;
  } catch {}
  closeSync(fd);
}
// Moves the workspace's journals to the name its current name gives (a merge into the file there if one exists), claims the result; the notes commit then commits delete and add as one rename.
export function syncJournals(notes: string, meta: { id: string; name: string }): boolean {
  const dir = join(notes, 'journal');
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
  const key = journalKey(meta);
  let moved = false;
  try {
    for (const f of readdirSync(dir)) {
      // A leftover `.merge-` file is a merge a crash cut short: the same work, from the moved-aside copy.
      const j = /^(\d{4}-\d{2}-\d{2})-([^/]+)\.md$/.exec(f), t = /^\.merge-(\d{4}-\d{2}-\d{2})-(.+)-[0-9a-f]{8}$/.exec(f);
      const m = j ?? t;
      if (!m || (j && m[2] === key) || journalOwner(m[2]) !== meta.id) continue;
      const from = join(dir, f), to = join(dir, `${m[1]}-${key}.md`);
      const was = lstatSync(from, { throwIfNoEntry: false }), there = lstatSync(to, { throwIfNoEntry: false });
      if (!was?.isFile() || was.nlink > 1 || (there && !there.isFile())) continue;
      if (there) {
        // Moved aside first, so a line an agent appends to the old name meanwhile lands in a new file for the next sync instead of being lost with the delete.
        const tmp = t ? from : join(dir, `.merge-${m[1]}-${key}-${randomBytes(4).toString('hex')}`);
        if (!t) renameSync(from, tmp);
        const src = openPlain(tmp, constants.O_RDWR), dst = openPlain(to, constants.O_RDWR | constants.O_APPEND);
        try {
          if (src === undefined || dst === undefined) continue; // the moved-aside file stays and is retried; it is never committed
          const old = readFileSync(dst, 'utf8'), add = readFileSync(src, 'utf8');
          const rest = old.includes(add) ? '' : newLines(old, add);
          if (rest) appendFileSync(dst, (old && !old.endsWith('\n') ? '\n' : '') + rest);
          ftruncateSync(src, 0); // merged: if the remove below fails, a retry has nothing left to append
        } finally {
          if (src !== undefined) closeSync(src);
          if (dst !== undefined) closeSync(dst);
        }
        try { rmSync(tmp); } catch (e) { console.warn(`notes: cannot remove ${tmp}: ${(e as Error).message}`); }
      } else renameSync(from, to);
      notesOwner.delete(from);
      notesOwner.set(to, { ws: meta.id, n: ++notesSeq });
      moved = true;
    }
  } finally {
    if (moved) saveNotesOwner();
  }
  return moved;
}

export function notesWritten(notes: string, ws: string, file: string) {
  claim(notes, ws, resolve(file));
  saveNotesOwner();
}


// mtime and size of every file under dir; does not follow symlinks or enter .git and embedded repos.
function stamps(dir: string, out = new Map<string, string>()) {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.name === '.git') continue;
      if (e.isDirectory()) existsSync(join(p, '.git')) || stamps(p, out);
      else {
        const s = lstatSync(p, { throwIfNoEntry: false });
        if (s) out.set(p, `${s.mtimeMs}:${s.size}`);
      }
    }
  } catch {} // a folder removed during the walk: the rest is still a fair snapshot
  return out;
}
// Async twin of stamps: keep in step. Only the fallback, see stampsOf.
async function stampsA(dir: string, out = new Map<string, string>()) {
  try {
    await Promise.all((await readdirP(dir, { withFileTypes: true })).map(async (e) => {
      const p = join(dir, e.name);
      if (e.name === '.git') return;
      if (e.isDirectory()) return (await exists(join(p, '.git'))) || void (await stampsA(p, out));
      const s = await lstatP(p).catch(() => undefined);
      if (s) out.set(p, `${s.mtimeMs}:${s.size}`);
    }));
  } catch {} // a folder removed during the walk: the rest is still a fair snapshot
  return out;
}
// Stamps of the files git can commit: those `git status` lists (modified, staged, deleted, untracked and not ignored). A file git ignores is never committed, so it needs no claim.
// A walk of every file cost ~0.9 s on a notes folder with 69k files, almost all ignored; this takes ~15-30 ms. An unchanged tracked file has no stamp, so a change by a call shows as a stamp that appears.
// A snapshot is `git` (the listed files) or `walk` (every file, when git fails, e.g. no repo yet). Two snapshots are only comparable in the same mode.
// shortcut: a folder with tens of thousands of untracked, not ignored files is as slow as the walk; add them to .gitignore.
type Stamps = { mode: 'git' | 'walk'; files: Map<string, string> };
const statusArgs = [...NOTES_GIT_SAFE, '--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', '.'];
const prefixArgs = [...NOTES_GIT_SAFE, 'rev-parse', '--show-prefix']; // porcelain paths are relative to the repo root: a notes folder inside a parent repo has a prefix
const stampOf = (code: string, s: { mtimeMs: number; size: number } | undefined) => `${code}:${s ? `${s.mtimeMs}:${s.size}` : 'gone'}`; // the status code too: `git rm` or `git add` of a file leaves mtime and size as they were; a deleted file is listed too, so its stamp appears and claims the delete
// path (absolute) -> status code of every listed file
function listed(dir: string, prefix: string, out: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const l of out.split('\0')) if (l.length > 3 && !l.endsWith('/') && l.slice(3).startsWith(prefix)) files.set(join(dir, l.slice(3 + prefix.length)), l.slice(0, 2)); // a folder entry is an embedded repo: never committed from here
  return files;
}
function stampsOf(dir: string): Stamps {
  try {
    const run = (args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe', maxBuffer: 256 * 1024 * 1024 });
    const files = listed(dir, run(prefixArgs).trim(), run(statusArgs));
    for (const [p, code] of files) files.set(p, stampOf(code, lstatSync(p, { throwIfNoEntry: false })));
    return { mode: 'git', files };
  } catch { return { mode: 'walk', files: stamps(dir) }; }
}
// The same snapshot in `mode`; undefined when git fails now but did not before.
async function stampsOfA(dir: string, mode: Stamps['mode']): Promise<Stamps | undefined> {
  if (mode === 'walk') return { mode, files: await stampsA(dir) };
  try {
    const files = listed(dir, (await gitA(dir, ...prefixArgs)).trim(), await gitA(dir, ...statusArgs));
    await Promise.all([...files].map(async ([p, code]) => files.set(p, stampOf(code, await lstatP(p).catch(() => undefined)))));
    return { mode, files };
  } catch { return undefined; }
}

// Call when a Bash call starts; the returned function, called when it ends, claims every notes file the call changed.
// shortcut: two workspaces' Bash calls (or a sub-agent turn) that change notes at the same moment can claim each other's unclaimed files, and run_in_background changes are missed; snapshot per process if that bites.
// The snapshot before the call stays sync: it must be complete before the command runs (~15-30 ms). shortcut: gate the tool with a PreToolUse hook and walk async if that bites.
export function notesBash(notes: string, ws: string) {
  const before = stampsOf(notes), start = notesSeq;
  return async () => {
    const now = await stampsOfA(notes, before.mode);
    if (!now) return void logLine(`notes: git failed after a Bash call in ${notes}, its changes are not claimed`); // never claim from snapshots of two kinds: every file would differ
    for (const f of new Set([...before.files.keys(), ...now.files.keys()])) {
      // In git mode a file only in `before` is clean now (another workspace committed it): not a change of this call. In walk mode it is a deleted file.
      if (before.files.get(f) !== now.files.get(f) && (now.mode === 'walk' || now.files.has(f))) claim(notes, ws, f, start);
    }
    saveNotesOwner();
  };
}

// A tool call of any agent in the workspace: claims Write/Edit/NotebookEdit files now and returns the claim-on-end function for a Bash call that may change notes.
// A sub-agent's Bash is snapshotted on its own only when its command names the notes folder; other writes of a sub-agent are caught by the turn snapshot in pump().
export function notesToolUse(notes: string, ws: string, arbiter: boolean, name: string, input: { file_path?: unknown; notebook_path?: unknown; command?: unknown }) {
  const file = name === 'NotebookEdit' ? input.notebook_path : input.file_path;
  if (name === 'Bash') return arbiter || (typeof input.command === 'string' && input.command.includes(notes)) ? notesBash(notes, ws) : undefined;
  if (['Write', 'Edit', 'NotebookEdit'].includes(name) && typeof file === 'string') notesWritten(notes, ws, file);
}

// Commits only the files this workspace's arbiter changed, so other workspaces' changes and whatever else is staged in a shared repo stay out.
// Never throws: files stay attributed and go in the next commit. Commits queue per notes folder, and git runs async so the event loop stays free; a commit that hits git's index.lock retries once.
// shortcut: attribution is per file: two workspaces editing one shared file before either commits put both edits in the last writer's commit, and changes made by the user (or by a sub-agent indirectly) are not committed except the workspace's own journal; claims of a workspace that is never asked to commit again stay in notes-owner.json.
const notesCommitQueues = new Map<string, Promise<unknown>>(); // per notes folder: a slow commit in one workspace's folder must not stall another's turn end
export function commitNotesAsync(notes: string, id: string, name: string): Promise<void> {
  let key = resolve(notes); // one queue per folder, whatever the spelling (trailing slash, symlink)
  try { key = realpathSync(key); } catch { /* not there yet: the resolved path stands */ }
  const run = (notesCommitQueues.get(key) ?? Promise.resolve()).then(() => commitNotesNow(notes, id, name));
  const tail = run.catch(() => {}).then(() => { if (notesCommitQueues.get(key) === tail) notesCommitQueues.delete(key); });
  notesCommitQueues.set(key, tail);
  return run;
}
async function commitNotesNow(notes: string, id: string, name: string) {
  try {
    const message = notesMessages.get(id); // taken before the git awaits: a turn that ends meanwhile sets the message of the next commit
    notesMessages.delete(id); // also when nothing is committed: a stale message must not name a later turn
    const at = await notesGitA(notes);
    try { syncJournals(notes, { id, name }); } catch (e) { console.warn(`notes: cannot move journals in ${notes}: ${(e as Error).message}`); }
    const mine = [...notesOwner].filter(([f, o]) => o.ws === id && !relative(notes, f).startsWith('..')).map(([f]) => f);
    const spec = ['--', ...mine.map((f) => `:(literal)${f}`), `:(glob)journal/????-??-??-*${idSuffix(id)}.md`, `:(glob)workspaces/${id}/**`, `:(glob)workspaces/_archive/${id}/**`, ...(await embeddedReposA(notes)).map((d) => `:(exclude)${d}`)];
    const paths = (await gitA(notes, ...at, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', ...spec)).split('\0').filter(Boolean).map((l) => l.slice(3));
    const top = (await gitA(notes, ...at, 'rev-parse', '--show-toplevel')).trim();
    const changed: string[] = [], absent: string[] = []; // absent: deleted from the tree (maybe staged), which `git add` refuses to name
    for (const p of paths) {
      const st = await lstatP(join(top, p)).catch(() => undefined);
      if (!st?.isSymbolicLink()) (st ? changed : absent).push(`:(top,literal)${p}`);
    }
    changed.push(...absent);
    if (changed.length) {
      const has = async (k: string) => { try { return !!(await gitA(notes, ...at, 'config', k)).trim(); } catch { return false; } };
      const env = (await has('user.name')) && (await has('user.email')) ? process.env : { ...process.env, GIT_AUTHOR_NAME: 'Jarvis', GIT_AUTHOR_EMAIL: 'jarvis@localhost', GIT_COMMITTER_NAME: 'Jarvis', GIT_COMMITTER_EMAIL: 'jarvis@localhost' };
      const g = async (...args: string[]) => (await execFileP('git', ['-C', notes, ...at, ...args], { encoding: 'utf8', env })).stdout.trim();
      const commit = async () => {
        const present = changed.filter((c) => !absent.includes(c));
        if (present.length) await g('add', '-A', '--', ...present);
        if (absent.length) await g('rm', '-q', '--cached', '--ignore-unmatch', '--', ...absent);
        await g('commit', '-m', message || fallbackSubject(paths), '-m', `Workspace: ${oneLine(name) || id}`, '--', ...changed);
      };
      try { await commit(); } catch (e) {
        if (!/index\.lock/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 300));
        await commit();
      }
    }
    for (const f of mine) if (notesOwner.get(f)?.ws === id) notesOwner.delete(f); // a claim another workspace took over while git ran stays
    if (mine.length) saveNotesOwner();
  } catch (e) {
    console.warn(`notes: commit failed in ${notes}: ${(e as Error).message}`);
  }
}
