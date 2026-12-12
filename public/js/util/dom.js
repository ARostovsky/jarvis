/** @type {(id: string) => any} any element: the ids are fixed in index.html, per-element types would only add casts */
export const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
export const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.appendChild(e);
  return e;
};
// localStorage can be blocked or hold junk: reads fall back to {}, failed writes are ignored.
export const arr = (x) => (Array.isArray(x) ? x : []); // a hand-edited or corrupt localStorage value must not break the render
export const loadJson = (key) => { try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; } };
export const saveJson = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };
export const short = (s, n) => (s = String(s ?? '').replace(/\s+/g, ' ')).length > n ? s.slice(0, n) + '…' : s;
/** @type {(tag: string, cls?: string | null, ...kids: any[]) => any} */
export const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null && k !== false)); return e; };
