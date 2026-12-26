import { $ } from './util/dom.js';

// Right-click menu: items are [label, action, danger?, hint?, hintLine?, askTwice?, value?, chevron?]; a label '-' is a separator. With no
// action the item renders as aria-disabled (not the disabled attribute, so the `title` tooltip still shows) and
// ignores clicks; `hintLine` repeats the hint as a muted second line inside the item. A `value` rides the row's
// right side as grey mono and a `chevron` adds the right-edge '›' of a row that opens a picker; both are
// aria-hidden, like the hint line, so the accessible name stays the label alone. An `askTwice` item asks
// twice like the header buttons (title.js): the first click arms it in place (Confirm? on the state color), a
// second click after the double-click guard fires, the arm disarms after its timeout on its own. With `anchor`
// (an element) the menu opens below it with a 4px gap, else at the pointer. onClose runs once when this menu
// closes or another menu replaces it.
let menuFrom = null; // what had the focus before the menu opened: it gets it back when the menu closes
let closed = null;
let armedItem = null; // [button, action, saved, armedAt] of the one armed item, if any
const ARM_MS = 3000, ARM_GUARD_MS = 300;
const disarmItem = () => {
  if (!armedItem) return;
  const [b, , saved] = armedItem;
  b.replaceChildren(...saved); // the whole row (label, value, chevron) comes back, not just its text
  b.classList.remove('armed');
  armedItem = null;
};
// The guard and the timeout mirror title.js askTwice; the timestamp in the timer keeps an old timer from
// cutting a re-arm short. Closing or replacing the menu disarms: the next open starts clean.
const clickArmed = (b, action) => {
  if (armedItem?.[0] === b) {
    if (Date.now() - armedItem[3] < ARM_GUARD_MS) return; // a rapid double click right after arming is one intent
    disarmItem();
    closeMenu();
    action();
    return;
  }
  disarmItem();
  const at = Date.now();
  armedItem = [b, action, [...b.childNodes], at];
  b.replaceChildren('Confirm?');
  b.classList.add('armed');
  setTimeout(() => { if (armedItem?.[0] === b && armedItem[3] === at) disarmItem(); }, ARM_MS);
};
export function menu(ev, items, onClose = null, anchor = null) {
  ev.preventDefault();
  ev.stopPropagation();
  const m = $('menu');
  if (!m.classList.contains('open')) menuFrom = document.activeElement;
  disarmItem();
  closed?.(); closed = onClose;
  m.replaceChildren(...items.map(([label, run, danger, hint, hintLine, askTwice, value, chevron]) => {
    if (label === '-') return Object.assign(document.createElement('hr'), { className: 'sep' });
    const b = document.createElement('button');
    b.className = danger ? 'danger' : '';
    b.setAttribute('role', 'menuitem');
    if (!run) b.setAttribute('aria-disabled', 'true'); // not `disabled`: the hint tooltip must show
    b.title = hint ?? '';
    // every row is one flex line of one height: the label, the grey mono value pushed right, the picker chevron at the right edge
    b.append(Object.assign(document.createElement('span'), { className: 'mn-l', textContent: label }));
    if (value != null) b.append(Object.assign(document.createElement('span'), { className: 'mn-v', textContent: value, ariaHidden: 'true' }));
    if (chevron) b.append(Object.assign(document.createElement('span'), { className: 'mn-c', textContent: '›', ariaHidden: 'true' }));
    if (hintLine) b.append(Object.assign(document.createElement('span'), { className: 'sub', textContent: hintLine, ariaHidden: 'true' })); // aria-hidden: the accessible name stays the label
    b.onclick = () => { if (!run) return; if (askTwice) return clickArmed(b, run); closeMenu(); run(); };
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
  disarmItem();
  m.classList.remove('open'); menuFrom = null;
  const c = closed; closed = null; c?.();
  if (was && f?.isConnected && (document.activeElement === document.body || m.contains(document.activeElement))) f.focus({ preventScroll: true });
}
addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#menu')) closeMenu(); });
addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && $('menu').classList.contains('open')) { ev.stopPropagation(); closeMenu(); } }, true);
