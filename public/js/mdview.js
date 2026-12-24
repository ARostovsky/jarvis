import { $ } from './util/dom.js';
import { openDlg } from './dlgkit.js';
import { renderMd } from './markdown.js';
import { ui } from './ui.js';

// The standalone markdown viewer window (#mdview): one reusable non-modal dialog over the chat.
// Any served .md link opens it instead of the system program (markdown.js openFile). Movable by its
// head, resizable by the corner grip, collapsible to its head bar; the geometry lives in the page
// only, nothing is persisted. Only one window exists: opening another file replaces the content.
const dlg = $('mdview'), body = $('mdBody'), fold = $('mdCollapse'), grip = $('mdGrip'), title = $('mdTitle');
let box = null, seq = 0; // box: the window geometry, kept while the page lives; seq: only the last open renders
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
function apply() {
  dlg.style.left = `${box.x}px`;
  dlg.style.top = `${box.y}px`;
  dlg.style.width = `${box.w}px`;
  if (!dlg.classList.contains('collapsed')) dlg.style.height = `${box.h}px`; // collapsed: the head bar alone, CSS takes the height back
}
// The house drag pattern (panelgeom.js): pointerdown, capture, delta, clamped.
function drag(el, on) {
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button || ev.target.closest('button')) return;
    ev.preventDefault();
    const x0 = ev.clientX, y0 = ev.clientY, p0 = { ...box };
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    const move = (e) => { box = { ...p0, ...on(p0, e.clientX - x0, e.clientY - y0) }; apply(); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); el.classList.remove('dragging'); }, { once: true });
  });
}
drag(dlg.querySelector('.dlg-head'), (p, dx, dy) => ({ x: clamp(p.x + dx, 0, innerWidth - p.w), y: clamp(p.y + dy, 0, innerHeight - (dlg.classList.contains('collapsed') ? 62 : p.h)) }));
drag(grip, (p, dx, dy) => ({ // the .dlg.wide clamp of dialog.css, kept inside the viewport
  w: clamp(p.w + dx, Math.min(900, innerWidth - 16), Math.min(1600, innerWidth - 16)),
  h: clamp(p.h + dy, 200, innerHeight - 16),
}));
fold.onclick = () => {
  const col = dlg.classList.toggle('collapsed');
  fold.setAttribute('aria-label', col ? 'Expand' : 'Collapse');
  fold.title = col ? 'Expand' : 'Collapse';
  if (col) dlg.style.height = '';
  else apply();
};
async function openMdViewer(abs) {
  const my = ++seq;
  const base = abs.split('/').pop() ?? abs;
  title.textContent = base ? base[0].toUpperCase() + base.slice(1) : base;
  if (!box) { // first open: the .dlg.wide defaults (dialog.css), centered
    const w = Math.round(clamp(innerWidth * .86, Math.min(900, innerWidth * .96), 1600));
    const h = Math.round(Math.min(860, innerHeight * .92));
    box = { w, h, x: (innerWidth - w) >> 1, y: (innerHeight - h) >> 1 };
  }
  if (!dlg.open) openDlg(dlg, { nonModal: true }); // no dim, no focus steal: read the file, reply in chat
  apply();
  body.replaceChildren();
  const r = await fetch(`/api/local-file?path=${encodeURIComponent(abs)}`).catch(() => null);
  if (my !== seq) return;
  if (!r?.ok) {
    const line = document.createElement('p');
    line.className = 'md-miss';
    line.textContent = 'file not available'; // the server answers 404 for denied paths too: no existence leaks
    return void body.replaceChildren(line);
  }
  const text = await r.text();
  if (my !== seq) return;
  body.replaceChildren(...renderMd(text, abs.slice(0, abs.lastIndexOf('/')))); // relative image refs resolve against the md file's own directory
  body.scrollTop = 0;
}
Object.assign(ui, { openMdViewer }); // markdown.js: a plain click on a served .md link
