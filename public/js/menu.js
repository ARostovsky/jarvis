import { $ } from './util/dom.js';

// Right-click menu: items are [label, action, danger?, hint?, hintLine?]; a label '-' is a separator. With no
// action the item renders as aria-disabled (not the disabled attribute, so the `title` tooltip still shows) and
// ignores clicks; `hintLine` repeats the hint as a muted second line inside the item. With `anchor` (an element)
// the menu opens below it with a 4px gap, else at the pointer. onClose runs once when this menu closes or
// another menu replaces it.
let menuFrom = null; // what had the focus before the menu opened: it gets it back when the menu closes
let closed = null;
export function menu(ev, items, onClose = null, anchor = null) {
  ev.preventDefault();
  ev.stopPropagation();
  const m = $('menu');
  if (!m.classList.contains('open')) menuFrom = document.activeElement;
  closed?.(); closed = onClose;
  m.replaceChildren(...items.map(([label, run, danger, hint, hintLine]) => {
    if (label === '-') return Object.assign(document.createElement('hr'), { className: 'sep' });
    const b = document.createElement('button');
    b.textContent = label;
    b.className = danger ? 'danger' : '';
    b.setAttribute('role', 'menuitem');
    if (!run) b.setAttribute('aria-disabled', 'true'); // not `disabled`: the hint tooltip must show
    b.title = hint ?? '';
    if (hintLine) b.append(Object.assign(document.createElement('span'), { className: 'sub', textContent: hintLine, ariaHidden: 'true' })); // aria-hidden: the accessible name stays the label
    b.onclick = () => { if (!run) return; closeMenu(); run(); };
    return b;
  }));
  m.classList.add('open');
  const r = anchor?.getBoundingClientRect();
  const x = r ? r.left : ev.clientX, y = r ? r.bottom + 4 : ev.clientY;
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = `${Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 8))}px`;
  (m.querySelector('button:not([aria-disabled="true"])') ?? m.querySelector('button')).focus();
}
export function closeMenu() {
  const m = $('menu'), was = m.classList.contains('open'), f = menuFrom;
  m.classList.remove('open'); menuFrom = null;
  const c = closed; closed = null; c?.();
  if (was && f?.isConnected && (document.activeElement === document.body || m.contains(document.activeElement))) f.focus({ preventScroll: true });
}
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#menu')) closeMenu(); });
addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && $('menu').classList.contains('open')) { ev.stopPropagation(); closeMenu(); } }, true);
