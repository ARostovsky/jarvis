// Telegram bridge: a separate, dependency-free process that is a loopback client of Jarvis (POST /api/say, POST /api/workspaces, POST /api/intent/create, GET /api/events, GET /api/workspaces, GET /api/health) and a long-polling Telegram bot. It opens no listener.
// The chat is a forum supergroup: one topic per workspace. Run it with `npm run telegram` (`--pair` prints the chat and sender ids once and exits).
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../server/tmpguard.ts';
import { debugRequest, debugResponse } from '../server/debug-log.ts';
import { validateAgainst } from '../runners/runner-schema.ts';
import { LOCK_EXIT } from './telegram-autostart.ts';

export type Cfg = {
  token: string; user: number; chat: number; jarvis: string; api: string; stateFile: string;
  debounceMs: number; syncMs: number; gapMs: number;
  retryMs?: number; // first wait before a send is retried after a network error or a 5xx, doubling (default 1 s)
  retryTotalMs?: number; // how long one message part is retried before it is dropped (default 60 s)
  drainMs?: number; // how long stop() waits for queued text to be sent (default 5 s)
  conflictMs?: number; // how long a 409 from getUpdates is retried before the bridge gives up (default 90 s)
  home?: string; // paths of a workspace created from the General topic must lie inside it (default: the home folder)
  backfill: number; // events forwarded from the history of a workspace seen for the first time (Infinity: all)
};

const LIMIT = 4096; // Bot API: sendMessage text is 1-4096 characters

// The API URL holds the token: every message that leaves this process goes through here.
export const redact = (s: string, token: string) => (token ? s.split(token).join('<token>') : s).replace(/\/bot[^/\s"']*/g, '/bot<token>');

// Jarvis runs shell commands for whoever can reach it, and the token travels in the API URL: Jarvis must be on loopback, Telegram must be https (loopback only for a test double).
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
function baseUrl(name: string, value: string, mustBeLoopback: boolean): string {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error(`${name} is not a URL`); }
  const loop = LOOPBACK.has(u.hostname);
  if (mustBeLoopback && !loop) throw new Error(`${name} must point to this machine (127.0.0.1, localhost or [::1])`);
  if (!mustBeLoopback && !loop && u.protocol !== 'https:') throw new Error(`${name} must be https`);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`${name} must be http(s)`);
  return value.replace(/\/+$/, '');
}

export const TELEGRAM_CONFIG_FILE = 'telegram.json';
// Secrets belong to config, not data (the connections.json pattern). Read at call time so a test can set XDG_CONFIG_HOME first.
export const telegramConfigFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'jarvis', TELEGRAM_CONFIG_FILE);

const EXAMPLE = new URL('../../templates/telegram/telegram.example.json', import.meta.url);
// The created file keeps this text in botToken: an unfilled file fails the start with one clear line, not a 401 from Telegram.
export const EXAMPLE_TOKEN = 'put the token from @BotFather here';

function backfill(v: unknown): number {
  if (v === undefined || v === '') return 10;
  if (v === 'all') return Infinity;
  return Number(v); // the schema has already proved a whole number from 0 to 999999
}

// Fail closed: without both ids nothing is forwarded in either direction. Every schema fault stops the start (unlike the server configs, the bridge has no defaults to fall back on); so does an unfilled file, with one line that names the file and its full path.
export function configFromJson(raw: unknown, pairing = false, file = telegramConfigFile()): Cfg {
  const bad = validateAgainst('telegram', raw, TELEGRAM_CONFIG_FILE)[0];
  if (bad) throw new Error(bad.message);
  const o = (raw ?? {}) as Record<string, any>;
  if (o.botToken === EXAMPLE_TOKEN) throw new Error(`${TELEGRAM_CONFIG_FILE}: botToken is not filled in; put the token from @BotFather in ${file}`);
  const id = (k: string): number => {
    const v = o[k];
    if (!Number.isInteger(v) || v === 0) { if (pairing) return 0; throw new Error(`${TELEGRAM_CONFIG_FILE}: ${k} is not set (a numeric id); run with --pair to find it and set it in ${file}`); } // 0 is the created default: no Telegram id is 0
    return v;
  };
  const url = (k: string, dflt: string, loopback: boolean) => baseUrl(k, typeof o[k] === 'string' && o[k].trim() ? o[k] : dflt, loopback);
  return {
    token: o.botToken, user: id('allowedUser'), chat: id('chatId'),
    jarvis: url('jarvisUrl', 'http://127.0.0.1:7777', true),
    api: url('apiBase', 'https://api.telegram.org', false), // apiBase: tests only
    stateFile: typeof o.stateFile === 'string' && o.stateFile.trim() ? o.stateFile : join(dataDir(), 'telegram-bridge.json'),
    debounceMs: 1500, syncMs: 10_000, gapMs: 3000, // Telegram allows about 20 messages a minute in a group
    backfill: backfill(o.backfill),
  };
}

// Reads telegram.json; a missing file means the bridge is not set up.
export function readTelegramConfig(file = telegramConfigFile(), pairing = false): Cfg {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${TELEGRAM_CONFIG_FILE}: ${file} is not there; start Jarvis to get it created with defaults, or cp '${fileURLToPath(EXAMPLE)}' '${file}' and fill in the token and the ids, and keep it private`);
    throw new Error(`${TELEGRAM_CONFIG_FILE}: ${file} is not valid JSON (${(e as Error).message})`);
  }
  return configFromJson(raw, pairing, file);
}

// The server creates telegram.json from the committed example when it is missing (the voice-config pattern): atomic write, mode 0600 (the file holds the bot token). Returns the created path. No validation here: a fault in the file stops only the bridge child, never the server.
export function initTelegramConfig(file = telegramConfigFile()): string | undefined {
  if (existsSync(file)) return;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, readFileSync(EXAMPLE), { mode: 0o600 });
  chmodSync(tmp, 0o600); // the mode of writeFileSync is cut by the umask, the chmod is not
  renameSync(tmp, file);
  return file;
}

// General-topic commands. Every value here is typed by the user or produced by a model, so nothing is trusted until it passed these checks.
const NAME_MAX = 64;
const USAGE = 'I can create a workspace: `/new <name> project=<absolute path> notes=<absolute path>` (project and notes are optional), or just say it in words. `/status` shows the workspaces and the Claude status. Nothing else is done from here.';
export type NewSpec = { name: string; project?: string; notes?: string };

// `/new My name project=/abs/path notes="/abs/with space"`: the name is what is left after the two key=value pairs are taken out. Quotes are allowed around any value.
export function parseNew(text: string): NewSpec | { error: string } {
  const rest = text.replace(/^\/new(@\w+)?/i, '');
  const spec: Record<string, string> = {};
  let dup = '';
  const name = rest.replace(/(?:^|\s)(project|notes)=("[^"]*"|'[^']*'|\S*)/gi, (_m, k: string, v: string) => { k = k.toLowerCase(); if (k in spec) dup = k; spec[k] = v.replace(/^(["'])(.*)\1$/, '$2'); return ' '; }).trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  if (dup) return { error: `${dup}= given twice` };
  const bad = nameError(name);
  if (bad) return { error: bad };
  return { name, ...(spec.project !== undefined && { project: spec.project }), ...(spec.notes !== undefined && { notes: spec.notes }) };
}
const nameError = (name: string) => !name ? 'the name is empty' : name.length > NAME_MAX ? `the name is longer than ${NAME_MAX} characters` : /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u3164\u115f\u1160]/u.test(name) ? 'the name has control, invisible or direction characters' : '';

// An absolute path with no `..` that lies strictly inside `home` once symlinks are resolved (the part that does not exist yet is checked through its nearest existing parent). Returns the resolved path, or the reason.
export function checkPath(what: string, p: string, home: string, mustBeDir: boolean): { path: string } | { error: string } {
  if (!p) return { error: `${what}: empty path` };
  if (/[\u0000-\u001f\u007f]/.test(p)) return { error: `${what}: the path has control characters` };
  if (!isAbsolute(p)) return { error: `${what}: the path must be absolute` };
  if (p.split('/').includes('..')) return { error: `${what}: the path must not contain ..` };
  let real: string;
  try {
    const abs = resolve(p), tail: string[] = [];
    let base = abs;
    for (;;) { try { real = realpathSync(base); break; } catch (e) { const up = dirname(base); if (up === base) throw e; tail.unshift(base.slice(up.length + 1)); base = up; } }
    real = join(real, ...tail);
  } catch { return { error: `${what}: cannot resolve the path` }; }
  let h: string;
  try { h = realpathSync(home); } catch { return { error: `${what}: the home folder is not readable` }; }
  if (!real.startsWith(h + sep)) return { error: `${what}: the path must be inside the home folder` };
  if (mustBeDir) { try { if (!statSync(real).isDirectory()) return { error: `${what}: not a folder` }; } catch { return { error: `${what}: the folder does not exist` }; } }
  else { try { if (!statSync(real).isDirectory()) return { error: `${what}: exists and is not a folder` }; } catch { /* the server makes it */ } }
  return { path: real };
}
// `~` and `~/x` mean the home folder; spliced as text, so a `..` after it is still seen by checkPath.
export const tilde = (p: string, home: string) => p === '~' ? home : p.startsWith('~/') ? `${home}/${p.slice(2)}` : p;
const code = (s: string) => `\`${s.replace(/`/g, "'")}\``;

// Markdown pieces are cut at MD_LIMIT so that escaping and tags still fit under LIMIT; a piece whose HTML is longer anyway goes out as plain text.
const MD_LIMIT = 3500;

// What opens and closes a fenced code block: split() and mdToHtml() both use these, so they always agree. A line like ```js inside a block is content, only a bare ``` closes it.
const FENCE_OPEN = /^[ \t]*```([^`\n]*)$/, FENCE_CLOSE = /^[ \t]*```[ \t]*$/;
// The opening fence line when `text` ends inside a block, else ''.
function openFence(text: string): string {
  let open = '';
  for (const l of text.split('\n')) if (open ? FENCE_CLOSE.test(l) : FENCE_OPEN.test(l)) open = open ? '' : l.trim();
  return open;
}

// Text of up to `limit` characters per piece, cut at the last line break when there is one. A cut inside a fenced code block closes the fence in this piece and reopens it in the next. Every piece consumes at least one character of the real text, so the loop always ends.
export function split(text: string, limit = LIMIT): string[] {
  const out: string[] = [];
  let rest = text, header = 0; // header: length of the reopened fence line (and its newline) at the start of rest
  const cutOf = (lim: number) => {
    const nl = rest.lastIndexOf('\n', lim);
    let cut = nl > header ? nl : lim;
    if (cut === lim && cut > header + 1 && /[\ud800-\udbff]/.test(rest[cut - 1])) cut--; // not inside a surrogate pair
    return Math.max(cut, Math.min(header + 1, rest.length));
  };
  while (rest.length > limit) {
    let cut = cutOf(limit), now = openFence(rest.slice(0, cut));
    if (now && limit - 4 > header) { cut = cutOf(limit - 4); now = openFence(rest.slice(0, cut)); } // room for the closing fence
    else now = ''; // a limit too small to keep the fence: cut plain
    out.push(rest.slice(0, cut) + (now ? '\n```' : ''));
    rest = (now ? now + '\n' : '') + rest.slice(cut).replace(/^\n/, '');
    header = now ? now.length + 1 : 0;
  }
  out.push(rest);
  return out.filter((p) => p.trim() && !p.split('\n').every((l) => !l.trim() || FENCE_OPEN.test(l))); // nothing but fence lines is nothing to send
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Emphasis on escaped text: `*`, `_` and `~~` runs open only after a start, space or punctuation and before a non-space (not before punctuation, except brackets and quotes), and close only after a non-space (not after punctuation, except .,!?;:)]} and quotes) and before an end, space or punctuation. So `src/*.ts`, `2**10` and snake_case stay literal. A closer ends the nearest matching opener; openers above it become literal, so the tags are always nested.
function emphasis(x: string): string {
  const parts: string[] = [], stack: { c: string; n: number; idx: number }[] = [];
  const space = (ch: string) => ch === '' || /\s/.test(ch);
  const punct = (ch: string) => /[\p{P}\p{S}]/u.test(ch);
  const tag = (c: string, n: number, close: boolean) => c === '~' ? (close ? '</s>' : '<s>') : n === 3 ? (close ? '</i></b>' : '<b><i>') : n === 2 ? (close ? '</b>' : '<b>') : (close ? '</i>' : '<i>');
  for (let i = 0; i < x.length;) {
    const c = x[i];
    if (c !== '*' && c !== '_' && c !== '~') { let j = i + 1; while (j < x.length && !'*_~'.includes(x[j])) j++; parts.push(x.slice(i, j)); i = j; continue; }
    let j = i; while (x[j] === c) j++;
    const n = j - i, prev = x[i - 1] ?? '', next = x[j] ?? '';
    i = j;
    if (n > 3 || (c === '~' && n !== 2)) { parts.push(c.repeat(n)); continue; }
    const open = !space(next) && (space(prev) || punct(prev) || prev === '\u0000') && (!punct(next) || /[\p{Ps}\p{Pi}"'*_~]/u.test(next));
    const close = !space(prev) && (space(next) || punct(next) || next === '\u0000') && (!punct(prev) || /[.,!?;:)\]}\p{Pe}\p{Pf}"'*_~]/u.test(prev));
    let rest = n;
    while (close && rest > 0) {
      let k = stack.length - 1;
      while (k >= 0 && !(stack[k].c === c && stack[k].n <= rest)) k--;
      if (k < 0) break;
      const e = stack[k];
      stack.length = k;
      parts[e.idx] = tag(c, e.n, false);
      parts.push(tag(c, e.n, true));
      rest -= e.n;
    }
    if (rest === n && open) { stack.push({ c, n, idx: parts.length }); parts.push(c.repeat(n)); } else if (rest) parts.push(c.repeat(rest));
  }
  return parts.join('');
}

// True when every tag of the HTML is closed in order and no `<` is left over, so Telegram will not refuse it for its structure.
export function wellFormed(html: string): boolean {
  const open: string[] = [];
  let tags = 0;
  for (const m of html.matchAll(/<(\/?)([a-z]+)(?: [^<>]*)?>/g)) {
    tags++;
    if (m[1] ? open.pop() !== m[2] : !open.push(m[2])) return false;
  }
  return !open.length && tags === (html.match(/</g) ?? []).length;
}

// Markdown to the HTML subset of the Bot API. Text is escaped first; code is lifted out before anything else is parsed so nothing inside it is touched. A marker without its partner stays literal.
export function mdToHtml(md: string): string {
  const hold: string[] = [];
  const keep = (html: string) => `\u0000${hold.push(html) - 1}\u0000`;
  const src = md.replace(/\u0000/g, '').split('\n'), lines: string[] = [];
  for (let i = 0; i < src.length; i++) { // fenced blocks first; one that never closes stays as typed
    const m = FENCE_OPEN.exec(src[i]);
    let j = i + 1;
    if (m) while (j < src.length && !FENCE_CLOSE.test(src[j])) j++;
    if (!m || j >= src.length) { lines.push(src[i]); continue; }
    const code = src.slice(i + 1, j).join('\n'), lang = /^\s*([\w+-]+)/.exec(m[1])?.[1];
    if (code.trim()) lines.push(keep(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${esc(code)}</code></pre>`));
    i = j;
  }
  const inline = (line: string) => {
    let x = line.replace(/`([^`\n]+)`/g, (_m, code: string) => keep(`<code>${esc(code)}</code>`));
    x = esc(x);
    x = x.replace(/\[([^\]\n]+)\]\(((?:https?|tg):\/\/[^()\s]+)\)/g, (_m, label: string, url: string) => keep(`<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`));
    x = x.replace(/https?:\/\/[^\s\u0000]+/g, (u) => { // a bare URL keeps its underscores and asterisks, but not the punctuation or markers that follow it
      let end = u.length;
      while (end > 0 && (/[.,:!?*_~'"]/.test(u[end - 1]) || (u[end - 1] === ')' && (u.slice(0, end).match(/\(/g) ?? []).length < (u.slice(0, end).match(/\)/g) ?? []).length))) end--;
      return keep(u.slice(0, end)) + u.slice(end);
    });
    return emphasis(x);
  };
  const out: string[] = [];
  const isRow = (l: string) => /^\s*\|.*\|?\s*$/.test(l) && l.includes('|');
  const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('|');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (isRow(l) && i + 1 < lines.length && isSep(lines[i + 1])) { // a table: monospace block, the cells stay literal text
      const rows = [l, lines[i + 1]];
      for (i += 2; i < lines.length && isRow(lines[i]); i++) rows.push(lines[i]);
      i--;
      out.push(keep(`<pre>${esc(rows.join('\n'))}</pre>`));
      continue;
    }
    if (/^\s{0,3}>/.test(l)) { // quote: consecutive lines form one block
      const q: string[] = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]); i++) q.push(inline(lines[i].replace(/^\s{0,3}>\s?/, '')));
      i--;
      out.push(keep(`<blockquote>${q.join('\n')}</blockquote>`));
      continue;
    }
    const h = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(l);
    if (h) { out.push(`<b>${inline(h[1]).replace(/<\/?b>/g, '')}</b>`); continue; }
    const li = /^(\s*)[-*]\s+(.*)$/.exec(l);
    out.push(li ? `${li[1]}• ${inline(li[2])}` : inline(l));
  }
  let html = out.join('\n');
  for (let prev = ''; prev !== html;) { prev = html; html = html.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => hold[+n]); }
  return html;
}

// One bridge per state file: a second copy would poll the same bot (Telegram answers 409) and double every message. A lock of a dead pid is stale.
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
// hooks: tests only, to force the races.
export function lock(file: string, hooks: { afterCreate?: () => void; afterRead?: () => void } = {}): () => void {
  mkdirSync(dirname(file), { recursive: true });
  const taken = () => new Error(`another telegram bridge took the lock ${file}`);
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      hooks.afterCreate?.();
      if (readFileSync(file, 'utf8') !== String(process.pid)) throw taken(); // a copy that treated our file as stale removed it
      return () => { try { if (readFileSync(file, 'utf8') === String(process.pid)) unlinkSync(file); } catch { /* already gone */ } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readFileSync(file, 'utf8').trim()); } catch { continue; }
      if (pid && alive(pid)) throw new Error(`another telegram bridge is running (pid ${pid}); lock file ${file}`);
      hooks.afterRead?.();
      // Take the stale file away by renaming it (atomic), then look at what was moved: if a live copy took over in between, the file moved was its fresh lock, and it goes back.
      const moved = `${file}.${process.pid}.stale`;
      try { renameSync(file, moved); } catch { continue; } // someone else took it away first
      let now = 0;
      try { now = Number(readFileSync(moved, 'utf8').trim()); } catch { /* unreadable: stale */ }
      if (now && alive(now)) {
        try { linkSync(moved, file); } catch { /* another copy has made a new lock meanwhile */ }
        unlinkSync(moved);
        throw taken();
      }
      unlinkSync(moved);
    }
  }
  throw new Error(`cannot take the lock ${file}`);
}

class TgError extends Error {
  code: number;
  retryAfter: number;
  migrated = false; // the chat id is that of a group that was upgraded to a supergroup (a new id)
  constructor(message: string, code = 0, retryAfter = 0) { super(message); this.code = code; this.retryAfter = retryAfter; }
}

// cursors: the last event forwarded per workspace, as its `at` plus how many events with exactly that `at` are done (events carry no sequence number, and two can share a millisecond).
type State = { chat: number; offset: number; topics: Record<string, number>; cursors: Record<string, { at: number; skip: number }>; pending: Record<string, { thread: number; tries: number; next: number }> };
const ABSENT_SYNCS = 3;
// `done` settles when polling ends: it rejects for an error that cannot be retried (bad token, another bot instance or a webhook).
type Handle = { stop(): Promise<void>; done: Promise<void> };

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => {
  if (signal?.aborted) return r();
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal?.removeEventListener('abort', done); r(); }
  signal?.addEventListener('abort', done);
});

export async function startBridge(cfg: Cfg): Promise<Handle> {
  if (!cfg.user || !cfg.chat) throw new Error('allowedUser and chatId are required');
  // `quit` ends polling, the SSE readers and the sync; `stop` also aborts a send in flight, and is used only after the queue had its time to drain.
  const quit = new AbortController();
  const stop = new AbortController();
  const log = (...a: unknown[]) => console.error(redact(a.map(String).join(' '), cfg.token));
  const origin = new URL(cfg.jarvis).origin;

  async function tg<T = any>(method: string, params: object = {}, timeoutMs = 30_000, signal = stop.signal): Promise<T> {
    let r: Response;
    const u = redact(`${cfg.api}/bot${cfg.token}/${method}`, cfg.token); // the URL holds the token: everything that reaches a log goes through redact
    debugRequest('POST', u, JSON.stringify(params));
    try {
      r = await fetch(`${cfg.api}/bot${cfg.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
    } catch (e) { throw new TgError(`${method}: ${(e as Error).name === 'AbortError' || signal.aborted ? 'aborted' : 'network error'}`); }
    await debugResponse(r, u);
    const j: any = await r.json().catch(() => ({}));
    if (!j.ok) {
      const err = new TgError(`${method}: ${j.error_code ?? r.status} ${j.description ?? ''}`, j.error_code ?? r.status, j.parameters?.retry_after ?? 0);
      err.migrated = j.parameters?.migrate_to_chat_id !== undefined || /upgraded to a supergroup/i.test(j.description ?? '');
      throw err;
    }
    return j.result;
  }

  async function jarvis<T = any>(path: string, body?: object, timeoutMs = 10_000): Promise<T | undefined> {
    const signal = AbortSignal.any([quit.signal, AbortSignal.timeout(timeoutMs)]);
    debugRequest(body === undefined ? 'GET' : 'POST', cfg.jarvis + path, body === undefined ? undefined : JSON.stringify(body));
    const r = await fetch(cfg.jarvis + path, body === undefined ? { headers: { origin }, signal } : { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    await debugResponse(r, cfg.jarvis + path);
    if (!r.ok) throw Object.assign(new Error(`jarvis ${path.split('?')[0]}: ${r.status}`), { detail: (await r.text().catch(() => '')).slice(0, 200) }); // detail: the reason Jarvis gave, for the user's reply, not for the log
    return r.status === 200 ? await r.json() as T : undefined;
  }
  // First event of Jarvis's own /api/health stream (then the stream is closed): what it reports about Claude, nothing else.
  async function healthLine(): Promise<string> {
    const ac = new AbortController(), signal = AbortSignal.any([quit.signal, ac.signal, AbortSignal.timeout(5000)]);
    try {
      const u = cfg.jarvis + '/api/health';
      debugRequest('GET', u);
      const r = await fetch(u, { headers: { origin }, signal });
      void debugResponse(r, u); // not awaited: a stream body ends only when the caller aborts, the excerpt line follows then
      if (!r.ok || !r.body) return 'Claude: unavailable';
      let buf = '';
      for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
        buf += chunk;
        const m = /^data: (.*)$/m.exec(buf);
        if (!m || !buf.includes('\n\n')) continue;
        const h = JSON.parse(m[1]);
        const inc = (Array.isArray(h.incidents) ? h.incidents : []).slice(0, 3).map((i: unknown) => String(i).slice(0, 100));
        return `Claude: ${String(h.level).slice(0, 20)}${h.description ? ` - ${String(h.description).slice(0, 100)}` : ''}${inc.length ? `\nIncidents: ${inc.join('; ')}` : ''}`;
      }
    } catch { /* below */ } finally { ac.abort(); }
    return 'Claude: unavailable';
  }

  // Topic map and update offset survive a restart.
  let state: State = { chat: cfg.chat, offset: 0, topics: {}, cursors: {}, pending: {} };
  try { const s = JSON.parse(readFileSync(cfg.stateFile, 'utf8')); if (s.chat === cfg.chat) state = { chat: cfg.chat, offset: Number(s.offset) || 0, topics: s.topics ?? {}, cursors: s.cursors ?? {}, pending: Object.fromEntries(Object.entries(s.pending ?? {}).filter(([, p]: [string, any]) => typeof p?.thread === 'number').map(([k, p]: [string, any]) => [k, { thread: p.thread, tries: Number(p.tries) || 0, next: Number(p.next) || 0 }])) }; } catch { /* first run */ }
  const save = () => {
    try { mkdirSync(dirname(cfg.stateFile), { recursive: true }); const tmp = `${cfg.stateFile}.tmp`; writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, cfg.stateFile); } catch (e) { log('state not saved:', (e as Error).message); }
  };

  const unlock = lock(`${cfg.stateFile}.lock`);
  try {
    const chat = await tg('getChat', { chat_id: cfg.chat });
    if (!chat?.is_forum) throw new Error('chatId is not a forum supergroup (enable Topics in the group)');
  } catch (e) {
    unlock();
    if (e instanceof TgError && e.migrated) throw new Error('chatId is the id of a group that was upgraded to a supergroup (turning on Topics does this) and has a new id: run `npm run telegram -- --pair` again and set the new chatId');
    throw e;
  }

  // The `/` menu of the group. Best effort: a refusal costs only the menu.
  await tg('setMyCommands', { commands: [{ command: 'help', description: 'List topics and commands' }, { command: 'status', description: 'Workspaces, cost, Claude status' }, { command: 'new', description: 'Create a workspace' }], scope: { type: 'chat', chat_id: cfg.chat } }).catch((e) => log('setMyCommands failed:', (e as Error).message));

  // One queue for the whole group, one send per `gapMs` (Telegram allows about 20 messages a minute in a group). Live text goes first; the backfill of a new workspace goes out only when no live chunk waits, and while a workspace has backfill waiting its live text queues behind it, so a topic stays in order. Each lane serves the workspaces round-robin, so a noisy one cannot starve the others.
  type Item = { thread?: number; text: string; ws: string; replyTo?: number };
  const lanes = { live: new Map<string, Item[]>(), backfill: new Map<string, Item[]>() };
  let pumping: Promise<void> = Promise.resolve(), busy = false, last = 0; // last: end of the latest send attempt
  const pending = () => Object.values(lanes).some((l) => l.size);
  function next(): Item | undefined {
    for (const lane of [lanes.live, lanes.backfill]) {
      const first = lane.entries().next().value;
      if (!first) continue;
      const [ws, items] = first;
      const item = items.shift()!;
      lane.delete(ws);
      if (items.length) lane.set(ws, items); // the workspace goes to the back of the line
      return item;
    }
  }
  // The gap is measured from the end of the last attempt, success or not. It uses the `stop` signal, so it holds while the queue drains after `quit`.
  function pump() {
    if (busy) return;
    busy = true;
    pumping = (async () => {
      let dropped = 0;
      while (pending()) {
        await sleep(Math.max(0, last + cfg.gapMs - Date.now()), stop.signal);
        if (stop.signal.aborted) { for (const l of Object.values(lanes)) { for (const q of l.values()) dropped += q.length; l.clear(); } break; }
        const item = next();
        if (!item) break;
        try { await sendChunk(item); } catch (e) { if (stop.signal.aborted) dropped++; else log('send failed:', (e as Error).message); } finally { last = Date.now(); }
      }
      if (dropped) log(`${dropped} queued message part(s) not sent: the bridge stopped`); // one line, not one per part
      busy = false;
    })();
  }
  // 429 waits retry_after; a network error (no HTTP status) and a 5xx wait 1 s, 2 s, 4 s ... with some jitter; all stop after `retryTotalMs`.
  async function sendChunk({ thread, text, ws, replyTo }: Item) {
    const t0 = Date.now();
    let plain = false;
    for (let tries = 0; ; tries++) {
      if (stop.signal.aborted) throw new TgError('sendMessage: stopped before it was sent');
      try {
        const html = plain ? '' : mdToHtml(text);
        await tg('sendMessage', { chat_id: cfg.chat, ...(html && html.length <= LIMIT && wellFormed(html) ? { text: html, parse_mode: 'HTML' } : { text }), ...(thread && { message_thread_id: thread }), ...(replyTo && { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }) });
        return;
      } catch (e) {
        if (!plain && e instanceof TgError && /can't parse entities/i.test(e.message)) { plain = true; continue; } // Telegram refused the markup: the original Markdown goes out as plain text
        if (e instanceof TgError && ws && /thread not found/i.test(e.message)) { if (state.topics[ws] === thread) forget(ws); return; } // topic deleted: the next sync makes a new one; a late chunk for an older topic must not drop the new one
        const rate = e instanceof TgError && e.code === 429;
        const wait = rate ? (e.retryAfter || 1) * 1000 + 100 : Math.min((cfg.retryMs ?? 1000) * 2 ** tries, 15_000) * (0.8 + Math.random() * 0.4);
        if (!(e instanceof TgError && (rate || e.code === 0 || e.code >= 500)) || Date.now() - t0 + wait > (cfg.retryTotalMs ?? 60_000)) throw e; // the pump logs it as `send failed`
        await sleep(wait, stop.signal);
      }
    }
  }
  function send(thread: number | undefined, text: string, ws = '', lane: keyof typeof lanes = 'live', replyTo?: number) {
    if (lanes.backfill.has(ws)) lane = 'backfill';
    const q = lanes[lane].get(ws) ?? [];
    for (const p of split(text, MD_LIMIT)) q.push({ thread, text: p, ws, replyTo });
    if (q.length) { lanes[lane].set(ws, q); pump(); }
  }

  // Merge a burst of arbiter text of one workspace into one message.
  const bursts = new Map<string, { lines: string[]; timer: NodeJS.Timeout }>();
  function push(ws: string, line: string) {
    const b = bursts.get(ws) ?? { lines: [] as string[], timer: undefined as any };
    b.lines.push(line);
    clearTimeout(b.timer);
    b.timer = setTimeout(() => flush(ws), cfg.debounceMs);
    bursts.set(ws, b);
  }
  function flush(ws: string) {
    const b = bursts.get(ws);
    bursts.delete(ws);
    if (b) { clearTimeout(b.timer); if (state.topics[ws]) send(state.topics[ws], b.lines.join('\n\n'), ws); }
  }
  // `result.text` repeats the last arbiter `text` of the turn, so only `text` events are forwarded. `ask` prompts stay in the web UI.
  // Relevant: the arbiter's own text, not a notice from Jarvis (a pipeline chat line). Agent-finished notices and other service lines (also `routed` events) are not sent, nor arbiter text that is only such a `[agent ...` header. What the user typed is not shown in the topic.
  const relevant = (e: any) => e.type === 'text' && e.agentId === 'arbiter' && !e.notice && typeof e.text === 'string' && !/^\s*\[agent \S+ [^\]\n]*\]\s*$/.test(e.text);
  const lineOf = (e: any): string => e.text;
  // The cursor never moves back: an event older than it (a clock that went back) is not forwarded.
  const cursor = (ws: string, at: number) => { const c = state.cursors[ws]; if (c && at < c.at) return; if (c && c.at === at) c.skip++; else state.cursors[ws] = { at, skip: 1 }; };

  // One SSE reader per workspace. The server sends one state batch and then `ready` (the UI rebuilds the screen from
  // it, no log replay); `&replay=N` asks for the last N events of the in-RAM tail before `ready`, which is this
  // bridge's backfill: what is newer than the cursor is forwarded from it (a first run only the last `backfill`
  // events), then the live events. N bounds an outage's coverage to the rotated window: a downtime older than the
  // tail leaves a gap no reader can fill. The cursor is saved before the text is queued: a crash loses a message, never repeats it.
  const readers = new Map<string, AbortController>();
  async function follow(ws: string, signal: AbortSignal) { // signal: quit or this workspace's own
    let delay = 1000;
    while (!signal.aborted) {
      try {
        const u = `${cfg.jarvis}/api/events?ws=${encodeURIComponent(ws)}&replay=5000`;
        debugRequest('GET', u);
        const r = await fetch(u, { signal, headers: { origin } });
        void debugResponse(r, u); // not awaited: a stream body ends only when the caller aborts, the excerpt line follows then
        if (r.status === 404) return;
        if (!r.ok || !r.body) throw new Error(`events ${r.status}`);
        let live = false, buf = '', same = 0;
        const replay: { at: number; e: any }[] = [];
        const first = !state.cursors[ws];
        for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
          buf += chunk;
          for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
            let e: any;
            try { e = JSON.parse(data); } catch { continue; }
            if (e.type === 'archived') { kick(); continue; }
            if (e.type === 'ready') {
              live = true; delay = 1000;
              const keep = first ? replay.slice(Math.max(0, replay.length - cfg.backfill)) : replay;
              for (const x of replay) cursor(ws, x.at);
              state.cursors[ws] ??= { at: 0, skip: 0 };
              save();
              const lines = keep.map((x) => lineOf(x.e));
              if (!first) for (const l of lines) push(ws, l); // missed while down: in order with the live text
              else if (lines.length && state.topics[ws]) send(state.topics[ws], lines.join('\n\n'), ws, 'backfill'); // history of a new workspace: slow lane
            } else if (!relevant(e)) continue;
            else if (!live) {
              const at = Number(e.at) || 0, c = state.cursors[ws];
              if (!c || at > c.at || (at === c.at && ++same > c.skip)) replay.push({ at, e });
            } else {
              const at = Number(e.at) || 0, c = state.cursors[ws];
              if (c && at < c.at) continue;
              cursor(ws, at);
              save();
              push(ws, lineOf(e));
            }
          }
        }
      } catch (e) { if (signal.aborted) return; log(`events ${ws}:`, (e as Error).message); }
      await sleep(delay, signal);
      delay = Math.min(delay * 2, 30_000);
    }
  }
  const unfollow = (ws: string) => { readers.get(ws)?.abort(); readers.delete(ws); };
  function forget(ws: string) { unfollow(ws); delete state.topics[ws]; delete state.cursors[ws]; bursts.delete(ws); save(); }

  async function ensureTopic(w: { id: string; name: string }) {
    for (let tries = 0; !state.topics[w.id]; tries++) {
      try {
        const t = await tg('createForumTopic', { chat_id: cfg.chat, name: (w.name || w.id).slice(0, 128) });
        state.topics[w.id] = t.message_thread_id;
        save();
      } catch (e) {
        if (!(e instanceof TgError && e.code === 429 && tries < 2)) throw e;
        await sleep((e.retryAfter || 1) * 1000 + 100, quit.signal);
        if (quit.signal.aborted) throw e;
      }
    }
  }

  const absent = new Map<string, number>(); // consecutive syncs without the workspace
  // Topics of archived workspaces wait in state.pending (kept in the state file) until Telegram deleted or closed them, or says they are gone. A failure backs off from syncMs doubling up to 10 min.
  const GONE = /thread not found|topic_id_invalid|topic_not_modified|topic_closed/i; // topic already gone or closed: done
  const removeLogged = new Set<number>(); // error codes already logged: a permanent failure retried every 10 min must not fill the log
  async function removeTopics() {
    for (const [ws, p] of Object.entries(state.pending)) {
      if (quit.signal.aborted) return;
      if (p.next > Date.now()) continue;
      const args = { chat_id: cfg.chat, message_thread_id: p.thread };
      try {
        try { await tg('deleteForumTopic', args, 30_000, quit.signal); } catch (e) {
          // Close only when Telegram refuses the delete for good (rights); a 429, a network error, a 5xx or a timeout is retried as a delete, else a glitch would leave the topic closed forever.
          if (quit.signal.aborted || !(e instanceof TgError) || (e.code !== 400 && e.code !== 403) || GONE.test(e.message)) throw e;
          await tg('closeForumTopic', args, 30_000, quit.signal);
          log(`topic of ${ws} closed, not deleted (${e.message}): the bot needs the can_manage_topics and can_delete_messages admin rights to delete topics`);
        }
        delete state.pending[ws];
      } catch (e) {
        if (quit.signal.aborted) return;
        if (e instanceof TgError && GONE.test(e.message)) delete state.pending[ws];
        else {
          p.tries++;
          p.next = Date.now() + Math.max(Math.min(cfg.syncMs * 2 ** p.tries, 600_000), e instanceof TgError ? e.retryAfter * 1000 : 0);
          const code = e instanceof TgError ? e.code : 0;
          if (!removeLogged.has(code)) { removeLogged.add(code); log(`topic of ${ws} not removed, retrying quietly:`, (e as Error).message); }
        }
      }
      save();
    }
  }
  // The workspace is archived: its topic moves from the map to the pending list; a later restore makes a new topic.
  function retire(ws: string) {
    const thread = state.topics[ws];
    forget(ws);
    state.pending[ws] = { thread, tries: 0, next: 0 };
    save();
  }

  // Workspaces to topics; a new workspace gets a topic.
  let swept = false; // the start sweep ran once with a usable list
  async function sync() {
    const answer = await jarvis('/api/workspaces');
    const list: { id: string; name: string }[] = answer?.workspaces ?? [];
    // Only an answer with a real workspace list counts as proof of absence; a malformed one retires nothing.
    const complete = Array.isArray(answer?.workspaces);
    // Start sweep: every stored topic of a workspace that is not active is retired at once, not after ABSENT_SYNCS. An empty list next to stored topics looks like a wrong data dir, so it waits for the absent path.
    if (complete && !swept && (list.length || !Object.keys(state.topics).length)) {
      swept = true;
      for (const ws of Object.keys(state.topics)) if (!list.some((w) => w.id === ws)) retire(ws);
    }
    for (const a of (answer?.archived ?? []) as { id: string }[]) {
      if (quit.signal.aborted) return;
      if (state.topics[a.id] && !list.some((w) => w.id === a.id)) retire(a.id);
    }
    await removeTopics();
    const ids = new Set(list.map((w) => w.id));
    for (const w of list) {
      if (quit.signal.aborted) return;
      try { await ensureTopic(w); } catch (e) { log(`topic for ${w.id}:`, (e as Error).message); continue; } // one failing workspace does not hold back the others
      if (!readers.has(w.id)) { const c = new AbortController(); readers.set(w.id, c); const sig = AbortSignal.any([quit.signal, c.signal]); void follow(w.id, sig).finally(() => { if (readers.get(w.id) === c) readers.delete(w.id); }); }
    }
    for (const ws of readers.keys()) if (!ids.has(ws)) unfollow(ws);
    // A workspace that stays away for several syncs in a row is gone (deleted or archived): its topic goes to the pending list and its cursor is dropped. One bad answer does not wipe the map.
    if (complete) for (const ws of Object.keys(state.topics)) {
      if (ids.has(ws)) { absent.delete(ws); continue; }
      const n = (absent.get(ws) ?? 0) + 1;
      if (n >= ABSENT_SYNCS) { absent.delete(ws); retire(ws); } else absent.set(ws, n);
    }
  }
  // `kick` (the server's `archived` event) ends the wait of the sync loop at once; kicks that come during a sync merge into one more run.
  let kicked = false, wake = new AbortController();
  const kick = () => { kicked = true; wake.abort(); };
  const syncLoop = (async () => {
    while (!quit.signal.aborted) {
      kicked = false; wake = new AbortController();
      try { await sync(); } catch (e) { log('sync:', (e as Error).message); }
      if (!kicked) await sleep(cfg.syncMs, AbortSignal.any([quit.signal, wake.signal]));
    }
  })();

  // Only the one allowed user in the one allowed chat. Anything else, including anonymous admins (sender_chat), is dropped silently.
  function accept(m: any): boolean {
    // Forwarded and inline-bot messages carry text the user did not write.
    return !!m && !m.sender_chat && !m.forward_origin && !m.forward_date && !m.via_bot && m.from?.id === cfg.user && m.chat?.id === cfg.chat && typeof m.text === 'string';
  }
  // 👀 on the user's message: the bridge delivered it to Jarvis (not that the arbiter read or answered it). Best effort: one cheap call outside the send queue, in order, never awaited by the caller, dropped when too many wait or the bridge is stopping; one log line per kind of failure.
  let reacting: Promise<void> = Promise.resolve(), reactWaiting = 0;
  const reactFailed = new Set<string>();
  function react(messageId: unknown) {
    if (typeof messageId !== 'number' || reactWaiting >= 20 || quit.signal.aborted) return;
    reactWaiting++;
    reacting = reacting.then(async () => {
      try { await tg('setMessageReaction', { chat_id: cfg.chat, message_id: messageId, reaction: [{ type: 'emoji', emoji: '👀' }] }, 10_000, quit.signal); } catch (e) {
        const kind = e instanceof TgError ? String(e.code) : 'error';
        if (!quit.signal.aborted && !reactFailed.has(kind)) { reactFailed.add(kind); log('reaction failed:', (e as Error).message); }
      } finally { reactWaiting--; }
    });
  }
  // The General topic: three commands and a model-read create request, nothing else. Replies go through the send queue.
  const recent: Record<'create' | 'intent' | 'status', number[]> = { create: [], intent: [], status: [] };
  const limited = (k: 'create' | 'intent' | 'status', max: number) => { const now = Date.now(), l = recent[k]; while (l.length && now - l[0] > 60_000) l.shift(); if (l.length >= max) return true; l.push(now); return false; };
  const reply = (text: string, to?: number) => send(undefined, text, '', 'live', to); // to: the user's message this answers (free text, whose reply may come late)
  async function listed(): Promise<{ id: string; name: string }[] | undefined> {
    const a = await jarvis('/api/workspaces').catch(() => undefined);
    return Array.isArray(a?.workspaces) ? [...a.workspaces, ...(Array.isArray(a.archived) ? a.archived : [])] : undefined;
  }
  async function status() {
    const [a, health] = await Promise.all([jarvis('/api/workspaces').catch(() => undefined), healthLine()]);
    const list: any[] | undefined = Array.isArray(a?.workspaces) ? a.workspaces : undefined;
    const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);
    const lines = list ? list.map((w) => { const r = num(w.running), q = num(w.waiting), p = num(w.parked); return `- ${code(String(w.name ?? w.id))}: ${[r && `running ${r}`, q && `waiting ${q}`, p && `parked ${p}`].filter(Boolean).join(', ') || 'idle'}, $${num(w.costUsd).toFixed(2)}`; }) : ['Workspaces: unavailable'];
    const total = list ? `\nTotal: $${list.reduce((n, w) => n + num(w.costUsd), 0).toFixed(2)}` : '';
    reply(`${lines.join('\n') || '(no workspaces)'}${total}\n${health}`);
  }
  // One creation at a time: the name check and the POST of the next one must not interleave with this one.
  let creating: Promise<void> = Promise.resolve();
  const create = (spec: NewSpec, to?: number) => (creating = creating.then(() => createNow(spec, to)).catch((e) => log('create failed:', (e as Error).message)));
  async function createNow(spec: NewSpec, to?: number) {
    const re = (t: string) => reply(t, to);
    const home = cfg.home ?? homedir();
    const bad = nameError(spec.name);
    const project = spec.project === undefined ? undefined : checkPath('project', tilde(spec.project, home), home, true);
    const notes = spec.notes === undefined ? undefined : checkPath('notes', tilde(spec.notes, home), home, false);
    const err = bad || (project && 'error' in project && project.error) || (notes && 'error' in notes && notes.error) || (project && notes && 'path' in project && 'path' in notes && project.path === notes.path && 'notes: must not be the project folder') || (project && notes && 'path' in project && 'path' in notes && project.path.startsWith(notes.path + sep) && 'notes: must not contain the project folder');
    if (err) return re(`Not created: ${err}`);
    const known = await listed();
    if (!known) return re('Not created: Jarvis did not answer.');
    if (known.some((w) => String(w.name).trim().toLowerCase() === spec.name.toLowerCase())) return re(`Not created: a workspace named ${code(spec.name)} exists already.`);
    if (limited('create', 5)) return re('Not created: at most 5 workspaces a minute.');
    try {
      const w = await jarvis('/api/workspaces', { name: spec.name, ...(project && 'path' in project && { project: project.path }), ...(notes && 'path' in notes && { notes: notes.path }) });
      re(`Created workspace ${code(String(w?.name ?? spec.name))} (${code(String(w?.id ?? '?'))}). Its topic appears within ${Math.round(cfg.syncMs / 1000)} s.`);
    } catch (e) { log('create failed:', (e as Error).message); re('detail' in (e as object) ? `Not created: ${(e as any).detail || 'Jarvis refused.'}` : 'Result unknown (Jarvis did not answer in time): check /status.'); } // no HTTP answer: the workspace may exist
  }
  const inflight = new Set<Promise<void>>(); // free-text requests being read
  async function general(m: any) {
    const text: string = m.text.trim();
    const cmd = /^\/(\w+)(?:@\w+)?(?:\s|$)/.exec(text)?.[1]?.toLowerCase();
    if (cmd === 'help') {
      const fresh = (await jarvis('/api/workspaces').catch(() => undefined))?.workspaces as { id: string; name: string }[] | undefined;
      const names = new Map<string, string>((fresh ?? []).map((w) => [w.id, w.name]));
      const lines = Object.keys(state.topics).filter((ws) => !fresh || names.has(ws)).map((ws) => `- ${names.get(ws) ?? ws}`); // not the ones Jarvis no longer has
      return reply(`Write in a workspace topic to talk to its Jarvis.\nTopics:\n${lines.join('\n') || '(none yet)'}\n\n${USAGE}`);
    }
    if (cmd === 'status') return limited('status', 10) ? reply('Too many requests, wait a minute.') : await status();
    if (cmd === 'new') {
      react(m.message_id);
      const spec = parseNew(text);
      return 'error' in spec ? reply(`Not created: ${spec.error}\n${USAGE}`) : await create(spec);
    }
    if (cmd || !text) return reply(USAGE);
    // Free text: one model turn extracts a request; the answer goes through the same checks as /new. It runs beside the poll loop (the call takes up to 45 s); the cap is taken here, before the first await.
    react(m.message_id);
    if (limited('intent', 10)) return reply('Too many requests, wait a minute.', m.message_id);
    const job = (async () => {
      let intent: any;
      try { intent = await jarvis('/api/intent/create', { text }, 45_000); } catch (e) { if (!quit.signal.aborted) { log('intent failed:', (e as Error).message); reply(`I could not read that.\n${USAGE}`, m.message_id); } return; }
      if (intent?.create !== true || typeof intent.name !== 'string') return reply(USAGE, m.message_id);
      await create({ name: intent.name.trim(), ...(typeof intent.project === 'string' && { project: intent.project }), ...(typeof intent.notes === 'string' && { notes: intent.notes }) }, m.message_id);
    })().catch((e) => log('free text failed:', (e as Error).message)).finally(() => inflight.delete(job));
    inflight.add(job);
  }
  async function onMessage(m: any) {
    if (!accept(m)) return;
    const thread: number | undefined = m.message_thread_id;
    if (!thread) return void await general(m);
    const ws = Object.keys(state.topics).find((k) => state.topics[k] === thread);
    if (!ws) return;
    try { await jarvis('/api/say', { ws, text: m.text }); } catch (e) { log('say failed:', (e as Error).message); send(thread, 'Jarvis did not take the message.', ws); return; } // straight to Jarvis, not through the send queue
    react(m.message_id);
  }

  let fatal: Error | undefined;
  let conflictSince: number | undefined, conflicts = 0;
  const pollLoop = (async () => {
    let delay = 1000;
    while (!quit.signal.aborted) {
      try {
        const ups: any[] = await tg('getUpdates', { offset: state.offset, timeout: 50, allowed_updates: ['message'] }, 65_000, quit.signal);
        delay = 1000; conflictSince = undefined; conflicts = 0;
        for (const u of ups) {
          if (quit.signal.aborted) break;
          state.offset = u.update_id + 1;
          save(); // before the work: a crash in the middle drops this update (at most once) instead of running it twice
          try { await onMessage(u.message); } catch (e) { log('update failed:', (e as Error).message); }
        }
      } catch (e) {
        if (quit.signal.aborted) break;
        log((e as Error).message);
        if (e instanceof TgError && e.code === 401) { fatal = e; quit.abort(); break; } // wrong token: retrying cannot help
        if (e instanceof TgError && e.code === 409) {
          // The lock rules out a second local copy, but after a quick restart Telegram still holds the old long poll for up to ~50 s. Retry for a while; a 409 that stays is another poller elsewhere or a webhook.
          const budget = cfg.conflictMs ?? 90_000;
          conflictSince ??= Date.now();
          if (Date.now() - conflictSince > budget) { fatal = new Error(`${e.message} (for more than ${Math.round(budget / 1000)} s: another program polls this bot, or a webhook is set)`); quit.abort(); break; }
          await sleep([budget / 45, budget / 18, budget / 9][Math.min(conflicts++, 2)], quit.signal); // 2 s, 5 s, then 10 s of the default budget
          continue;
        }
        if (e instanceof TgError && e.code === 429) delay = Math.max(delay, e.retryAfter * 1000);
        await sleep(delay, quit.signal);
        delay = Math.min(delay * 2, 30_000);
      }
    }
  })();

  let closed: Promise<void> | undefined;
  const shutdown = () => closed ??= (async () => {
    quit.abort();
    await Promise.allSettled([pollLoop, syncLoop, reacting, ...inflight]);
    for (const ws of [...bursts.keys()]) flush(ws); // text still waiting for its debounce goes out now
    const t = setTimeout(() => stop.abort(), cfg.drainMs ?? 5000);
    await pumping; // the queue ends by itself when the stop signal aborts a send in flight
    clearTimeout(t);
    stop.abort();
    unlock();
  })();
  const done = pollLoop.then(shutdown).then(() => { if (fatal) throw fatal; });
  done.catch(() => {}); // the caller may not wait for it
  return { stop: shutdown, done };
}

export type Paired = { chat: number; type?: string; title?: string; from?: number; username?: string; firstName?: string; senderChat?: boolean; forum?: boolean };

// Waits for a message the bot sees and takes the newest one, a supergroup's first: a basic group that was upgraded to a supergroup (Topics does that) leaves older updates with its dead id. Forwards nothing and confirms no update.
export async function pair(cfg: Cfg): Promise<Paired> {
  for (;;) {
    const t0 = Date.now();
    const r = await fetch(`${cfg.api}/bot${cfg.token}/getUpdates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ timeout: 50, allowed_updates: ['message'] }), signal: AbortSignal.timeout(65_000) }).catch(() => undefined);
    const j: any = await r?.json().catch(() => undefined);
    if (j && j.ok === false) throw new Error(`getUpdates: ${j.error_code} ${j.description ?? ''}`);
    const msgs: any[] = (j?.result ?? []).map((u: any) => u.message).filter((m: any) => m?.chat);
    const m = msgs.findLast((x) => x.chat.type === 'supergroup') ?? msgs.at(-1);
    if (m) {
      let forum: boolean | undefined; // undefined: not checked or could not be
      if (m.chat.type !== 'private') {
        const c: any = await fetch(`${cfg.api}/bot${cfg.token}/getChat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: m.chat.id }), signal: AbortSignal.timeout(10_000) }).then((x) => x.json()).catch(() => undefined);
        if (c?.ok) forum = !!c.result?.is_forum;
      }
      return { chat: m.chat.id, type: m.chat.type, title: m.chat.title, from: m.from?.id, username: m.from?.username, firstName: m.from?.first_name, senderChat: !!m.sender_chat, forum };
    }
    if (Date.now() - t0 < 1000) await sleep(2000); // an error or a non-JSON answer must not become a hot loop
  }
}

export function describePair(p: Paired): string {
  const out = [`chat id: ${p.chat} (${p.type ?? '?'}${p.title ? `, "${p.title}"` : ''})`, `sender id: ${p.from} (${[p.firstName, p.username && `@${p.username}`].filter(Boolean).join(' ') || 'no name'})`];
  if (p.senderChat) out.push('WARNING: sent as a chat (anonymous admin); this is not your user id. Turn off "remain anonymous" and write again.');
  else if (p.type === 'private') out.push('WARNING: a private chat, not the group. Write in the group (any topic) and run --pair again.');
  if (p.type !== 'private' && p.type !== 'supergroup') out.push(`WARNING: this chat is a ${p.type ?? 'chat of unknown type'}, not a supergroup. Turn on Topics in the group settings (that makes it a supergroup with a new id), write again and run --pair again.`);
  else if (p.type === 'supergroup' && p.forum === false) out.push('WARNING: Topics is off in this group. Turn it on in the group settings, then run --pair again.');
  out.push('Set allowedUser and chatId in telegram.json to these.');
  return out.join('\n');
}

if (import.meta.main) {
  // The server passes its own address when it starts the bridge (--jarvis); a manual run takes it from telegram.json.
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
  const fail = (e: unknown, token = '') => {
    const msg = redact((e as Error).message, token);
    console.error(msg);
    process.exit(msg.startsWith('another telegram bridge') ? LOCK_EXIT : 1); // the server started us: it tells this apart from a real failure
  };
  const pairing = process.argv.includes('--pair');
  // A schema fault message echoes the bad value, so the token is redacted even before the config could be built.
  const tokenOf = () => { try { const o = JSON.parse(readFileSync(telegramConfigFile(), 'utf8')); return typeof o?.botToken === 'string' ? o.botToken : ''; } catch { return ''; } };
  let cfg: Cfg | undefined;
  try {
    cfg = readTelegramConfig(undefined, pairing);
    if (arg('jarvis')) cfg.jarvis = baseUrl('jarvisUrl', arg('jarvis')!, true);
    if (pairing) {
      console.log('Write one message to the bot in the group...');
      console.log(describePair(await pair(cfg)));
    } else {
      const b = await startBridge(cfg);
      console.error(`telegram bridge up, Jarvis at ${cfg.jarvis}`);
      for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => void b.stop().then(() => process.exit(0)));
      await b.done;
    }
  } catch (e) { fail(e, cfg?.token ?? tokenOf()); }
}
