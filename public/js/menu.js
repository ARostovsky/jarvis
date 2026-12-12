import { $ } from './util/dom.js';

// Right-click menu: items are [label, action, danger?, hint?]; onClose runs once when this menu closes or another menu replaces it.
let menuFrom = null; // what had the focus before the menu opened: it gets it back when the menu closes
let closed = null;
export function menu(ev, items, onClose = null) {
  ev.preventDefault();
  ev.stopPropagation();
  const m = $('menu');
  if (!m.classList.contains('open')) menuFrom = document.activeElement;
  closed?.(); closed = onClose;
  m.replaceChildren(...items.map(([label, run, danger, hint]) => Object.assign(document.createElement('button'), {
    textContent: label, className: danger ? 'danger' : '', role: 'menuitem', disabled: !run, title: hint ?? '', onclick: () => { closeMenu(); run(); }, // no run = disabled, the hint says why
  })));
  m.classList.add('open');
  m.style.left = `${Math.min(ev.clientX, innerWidth - m.offsetWidth - 8)}px`;
  m.style.top = `${Math.min(ev.clientY, innerHeight - m.offsetHeight - 8)}px`;
  (m.querySelector('button:not(:disabled)') ?? m.querySelector('button')).focus();
}
export function closeMenu() {
  const m = $('menu'), was = m.classList.contains('open'), f = menuFrom;
  m.classList.remove('open'); menuFrom = null;
  const c = closed; closed = null; c?.();
  if (was && f?.isConnected && (document.activeElement === document.body || m.contains(document.activeElement))) f.focus({ preventScroll: true });
}
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#menu')) closeMenu(); });
addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && $('menu').classList.contains('open')) { ev.stopPropagation(); closeMenu(); } }, true);
