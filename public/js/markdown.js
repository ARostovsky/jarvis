import { postJson } from './api.js';
import { agents, ARBITER, WS } from './state.js';
import { ui } from './ui.js';
import { note, toast } from './util/toast.js';

 // total and ceiling of the open workspace, from the tab poll
export const atBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 40;
// Relative chat paths: one batched POST /api/local-file/resolve per 50 ms of rendering (per workspace), answers cached 30 s (misses too), so a long log is a few requests, not one per word.
const relCache = new Map(), relWait = new Map();
let relTimer = 0;
// Relative-path resolver, exported for ask.js (option images): one batched POST for every caller.
export function resolveRel(q, found) {
  const key = `${WS}\0${q}`, hit = relCache.get(key);
  if (hit && Date.now() - hit.t < 30000) return void (hit.abs && found(hit.abs));
  if (!relWait.has(key)) relWait.set(key, []);
  relWait.get(key).push(found);
  if (!relTimer) relTimer = setTimeout(async () => {
    relTimer = 0;
    const batch = [...relWait.entries()].map(([k, cbs]) => ({ k, ws: k.slice(0, k.indexOf('\0')), p: k.slice(k.indexOf('\0') + 1), cbs }));
    relWait.clear();
    for (const ws of new Set(batch.map((b) => b.ws))) {
      const mine = batch.filter((b) => b.ws === ws);
      for (let i = 0; i < mine.length; i += 50) {
        const part = mine.slice(i, i + 50);
        const got = await postJson('/api/local-file/resolve', { ws, paths: part.map((b) => b.p) }).then((r) => (r.ok ? r.json() : {}), () => ({}));
        for (const b of part) {
          const abs = got[b.p] ?? null;
          relCache.set(b.k, { abs, t: Date.now() });
          if (abs) b.cbs.forEach((f) => f(abs));
        }
      }
    }
  }, 50);
}
// Markdown subset agents use: ``` fences, pipe tables, `code`, **bold**, [label](url) and bare URLs (http/https only). Built with DOM nodes, never innerHTML, so agent text cannot inject markup.
// An agent id in a message (the "⇒ id:" routing lines, "[agent id finished]" notices, report bodies) opens that agent's chat, the same `select` as a node click. Only ids this workspace knows become links; a look-alike word or an id of another workspace stays text. The regex is rebuilt when the id list changed, so a removal plus a spawn between two renders cannot leave a stale alternation.
let idRe = null, idKey = null;
function agentLinks(t) {
  if (!t) return [];
  const ids = [...agents.keys()].filter((id) => id !== ARBITER);
  const key = ids.join('\0');
  if (key !== idKey) {
    idKey = key;
    idRe = ids.length ? new RegExp(`(?<![a-z0-9-])(${ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![a-z0-9])`) : null;
  }
  if (!idRe) return [document.createTextNode(t)];
  return t.split(idRe).map((p, i) => {
    if (i % 2 === 0 || !agents.has(p)) return document.createTextNode(p); // odd pieces are the captured ids; a removed one is text again
    const a = document.createElement('a');
    a.className = 'agent-link';
    a.textContent = p;
    a.setAttribute('role', 'link');
    a.tabIndex = 0; // focusable: Enter and Space activate it like a click
    a.onclick = () => ui.select?.(p);
    a.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ui.select?.(p); } };
    return a;
  });
}
function inlineMd(text, base) {
  const link = (href, label, rel = 'noopener noreferrer') => Object.assign(document.createElement('a'), { href, textContent: label, target: '_blank', rel });
  // Path to a local file, served by /api/local-file (the server decides what is allowed): absolute, or relative with an optional :line[:col] (resolved lazily by resolveRel, plain text unless the server finds a file). Not after a word char, "/" or ":" so URLs stay text.
  const EXT = 'png|jpe?g|webp|gif|svg|pdf|txt|md|log|json|tsx?|m?js|css|html|ya?ml|toml|py';
  const FILE = `(?:[\\w.@+~-]+\\/)*[\\w.@+~-]+\\.(?:${EXT})`;
  const PATH = new RegExp(`((?<![\\w/.:~@-])(?:\\/${FILE}|${FILE}(?::\\d+(?::\\d+)?)?)(?![\\w/]|\\.\\w))`, 'i');
  // Plain left click opens the file in the system program (POST /api/local-file/open); the href stays for middle/ctrl-click. A served .md opens the in-app viewer window instead (ui.openMdViewer, mdview.js); without the viewer the system program stays.
  const openFile = (q) => (e) => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (/\.md$/i.test(q) && ui.openMdViewer) return void ui.openMdViewer(q);
    postJson('/api/local-file/open', { path: q }).then(async (r) => {
      if (r.ok) return note('opened in system viewer');
      if (r.status === 415) return void window.open(`/api/local-file?path=${encodeURIComponent(q)}`, '_blank', 'noopener'); // html/svg: browser tab only
      toast(`open failed: ${r.status === 404 ? 'file not available' : r.status === 429 ? 'too many opens, wait a moment' : (await r.json().catch(() => ({}))).error ?? r.status}`);
    }, () => toast('open failed: server not reachable'));
  };
  const fileLink = (q, abs) => { const a = link(`/api/local-file?path=${encodeURIComponent(abs)}`, q, 'noopener'); a.onclick = openFile(abs); return a; };
  const paths = (t, linkIds = true) => t.split(PATH).flatMap((q, i) => {
    if (i % 2 === 0) return linkIds ? agentLinks(q) : [document.createTextNode(q)]; // a code span keeps its ids verbatim, like the bold text
    if (q[0] === '/') return fileLink(q, q);
    const span = document.createElement('span');
    span.textContent = q;
    resolveRel(q, (abs) => span.replaceWith(fileLink(q, abs)));
    return span;
  });
  // An image ![alt](src): http(s) direct, an absolute local path via /api/local-file, a relative one once resolveRel finds it. Same pattern as the ask option images (ask.js). With a base (the viewer, mdview.js) a relative src resolves against the md file's own directory, not the chat bases: resolveRel looks in the open workspace only.
  const imgOf = (p, base) => {
    const m = p.match(/^!\[([^\]\n]+)\]\((.+)\)$/), img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = m[1];
    const src = m[2];
    if (/^https?:\/\//i.test(src)) img.src = src;
    else if (src.startsWith('/')) img.src = `/api/local-file?path=${encodeURIComponent(src)}`;
    else if (base) img.src = `/api/local-file?path=${encodeURIComponent(`${base}/${src}`)}`;
    else resolveRel(src, (abs) => { img.src = `/api/local-file?path=${encodeURIComponent(abs)}`; });
    return img;
  };
  return text.split(/(!\[[^\]\n]+\]\([^\s)]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\)|https?:\/\/[^\s<>]+)/).flatMap((p, i) => {
    if (i % 2 === 0) return paths(p);
    if (p[0] === '!') return [imgOf(p, base)];
    if (p[0] === '`') { const c = document.createElement('code'); c.append(...paths(p.slice(1, -1), false)); return [c]; }
    if (p[0] === '*') return [Object.assign(document.createElement('strong'), { textContent: p.slice(2, -2) })];
    if (p[0] === '[') { const m = p.match(/^\[(.+)\]\((.+)\)$/); return [/^https?:\/\//i.test(m[2]) ? link(m[2], m[1]) : document.createTextNode(p)]; }
    let url = p; // bare URL: trailing punctuation, and a ")" with no "(" before it, belong to the sentence
    while (/[.,;:!?'"\]]$/.test(url) || (url.endsWith(')') && !url.includes('('))) url = url.slice(0, -1);
    return [link(url, url), document.createTextNode(p.slice(url.length))];
  });
}
export function renderMd(text, base) {
  const out = [], lines = text.split('\n'), para = [];
  const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const flush = () => {
    while (para.length && !para[0].trim()) para.shift();
    while (para.length && !para.at(-1).trim()) para.pop();
    if (para.length) out.push(...inlineMd(para.join('\n'), base));
    para.length = 0;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      const src = code.join('\n'), box = document.createElement('div'), btn = Object.assign(document.createElement('button'), { textContent: 'Copy', type: 'button' });
      const status = document.createElement('span'); // the label is covered by aria-label, so the result is announced here
      let timer;
      const show = (label) => { btn.textContent = status.textContent = label; clearTimeout(timer); timer = setTimeout(() => { btn.textContent = 'Copy'; status.textContent = ''; }, 1500); };
      status.setAttribute('role', 'status');
      btn.setAttribute('aria-label', 'Copy code');
      btn.onclick = async () => { try { await navigator.clipboard.writeText(src); show('Copied'); } catch { show('Failed'); } }; // no clipboard (insecure context) throws too
      box.className = 'codeblock';
      box.append(Object.assign(document.createElement('pre'), { textContent: src }), btn, status);
      out.push(box);
    } else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/.test(lines[i + 1] ?? '')) {
      flush();
      const table = document.createElement('table');
      const tr = (cells, tag) => table.appendChild(document.createElement('tr')).append(...cells.map((c) => { const td = document.createElement(tag); td.append(...inlineMd(c, base)); return td; }));
      tr(row(l), 'th');
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) tr(row(lines[i]), 'td');
      i--;
      out.push(table);
    } else if (/^(#{1,6})\s/.test(l)) { // a full ATX heading line, block like a fence or a table
      flush();
      const m = l.match(/^(#{1,6})\s(.*)$/), h = document.createElement(`h${m[1].length}`);
      h.append(...inlineMd(m[2], base));
      out.push(h);
    } else if (/^([-*]|\d+\.)\s+/.test(l)) { // consecutive top-level items make one list; deeper indentation stays plain text
      flush();
      const kind = (s) => (/^[-*]\s/.test(s) ? 'ul' : /^\d+\.\s/.test(s) ? 'ol' : null);
      const list = document.createElement(kind(l));
      while (i < lines.length && kind(lines[i]) === list.tagName.toLowerCase()) {
        const item = document.createElement('li');
        item.append(...inlineMd(lines[i].match(/^([-*]|\d+\.)\s+(.*)$/)[2], base));
        list.append(item);
        i++;
      }
      i--;
      out.push(list);
    } else para.push(l);
  }
  flush();
  return out;
}
