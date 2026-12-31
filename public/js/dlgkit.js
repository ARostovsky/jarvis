import { busyClick } from './api.js';
import { ui } from './ui.js';
import { $, h } from './util/dom.js';
import { note } from './util/toast.js';

// The dialog frame kit: one head, one close cross, a guarded footer, master-detail list rows, the
// state chip map and the small builders (switch, the Connections Settings section pattern, warning
// bar, detail tabs, empty state). Low layer: imports only util/, ui.js and api.js (itself low), so
// every dialog module may import it.

// ---- state chips: one look per state, the text always says the state ----
const CHIPS = {
  approved: ['Approved', 'ok'],
  'not-approved': ['Not approved', 'warn'],
  changed: ['Changed', 'warn'],
  invalid: ['Invalid', 'crit'],
  failed: ['Failed', 'crit'],
  running: ['Running', 'ok'],
  waiting: ['Waiting', 'warn'],
  queued: ['Queued', 'n'],
  done: ['Done', 'n'],
  stopped: ['Stopped', 'n'],
  unknown: ['Unknown', 'n'],
  'needs-you': ['Needs you', 'warn'],
  paused: ['Paused', 'warn'],
  idle: ['Idle', 'n'],
};
export function chip(state, text) {
  const [label, cls] = CHIPS[state] ?? [String(state), 'n'];
  return h('span', `chip ${cls}`, text ?? label);
}
// The word of a state chip without the element, for titles and aria-labels.
export const chipLabel = (state) => (CHIPS[state] ?? [String(state), 'n'])[0];

// ---- list rows ----
// One master-detail row: name and chips on line 1, one sub-line under it, the Undo link in its own
// right column. `dis` is the sub-line word of a grey row ("Disabled here", "Disabled everywhere"),
// or true for grey without a word; `failText` replaces the sub-line with the failure text.
/**
 * @param {{ key?: string, name: string, chips?: Element[], sub?: string, subTitle?: string, dis?: string | boolean, failText?: string, changed?: boolean, undoTitle?: string, onUndo?: () => void, selected?: boolean, onSelect?: () => void }} o
 */
export function mdRow({ key, name, chips = [], sub = '', subTitle = '', dis = false, failText = '', changed = false, undoTitle = 'Revert this row', onUndo, selected = false, onSelect }) {
  const row = h('button', `md-row${dis || failText ? ' dis' : ''}${selected ? ' sel' : ''}${changed ? ' chg' : ''}`);
  row.type = 'button';
  if (key != null) row.dataset.name = key;
  const nm = h('span', 'md-name', name); nm.title = name; // the row clips a long name: the title carries it in full
  row.append(h('span', 'md-top', nm, h('span', 'md-chips', ...chips)));
  const s = h('div', 'md-sub');
  if (failText) {
    s.textContent = failText;
    s.title = subTitle || failText;
  } else if (dis) {
    if (dis !== true) s.append(h('b', '', dis), ' · ');
    s.append(sub);
    s.title = subTitle || sub;
  } else {
    s.textContent = sub;
    s.title = subTitle || sub;
  }
  row.append(s);
  if (changed && onUndo) {
    const u = h('span', 'md-undo', 'Undo');
    u.setAttribute('role', 'button');
    u.tabIndex = 0;
    u.title = undoTitle;
    const undo = (ev) => { ev.stopPropagation(); onUndo(); };
    u.onclick = undo;
    u.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); undo(ev); } };
    row.append(u);
  } else row.append(h('span', 'md-side'));
  if (onSelect) row.onclick = () => onSelect();
  return row;
}

// Rows that run first, then the lower sublist, each alphabetical by name (dataset.name). The lower
// sublist gets its heading (with a neutral count chip) only when it has rows.
export function sortSublists(rows, isDown, lowerTitle) {
  const by = (a, b) => String(a.dataset.name ?? '').localeCompare(String(b.dataset.name ?? ''));
  const down = rows.filter(isDown).sort(by), up = rows.filter((r) => !isDown(r)).sort(by);
  const out = [...up];
  if (down.length) out.push(h('div', 'md-cap', lowerTitle, h('span', 'chip n', String(down.length))), ...down);
  return out;
}

// ---- small builders ----
// The "Enabled in this workspace" / "Disabled everywhere" switch: label and a hint under it, the
// knob on the right. `on` is the checked state; the caller owns what the check means.
export function switchRow({ on, disabled = false, label, hintOn = '', hintOff = '', hintDisabled = '', onChange }) {
  const sw = h('button', 'sw', h('i', 'sw-knob'));
  sw.type = 'button';
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(!!on));
  sw.disabled = !!disabled;
  sw.onclick = () => {
    const next = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', String(next));
    onChange?.(next);
  };
  return h('div', 'sw-row', h('div', 'sw-txt', h('div', 'sw-l', label), h('div', 'sw-hint', disabled ? hintDisabled : on ? hintOn : hintOff)), sw);
}

export const warnBar = (text) => h('div', 'warnbar', text);

// ---- the Connections Settings pattern, shared by Connections, Squads and the two Settings tabs ----
// The section builder (Q24 B): the title and its one-line purpose in a left column, the rows fill the
// right column. A `wide` section stacks its title above the body instead: the Models table needs the
// whole pane width. `caption` may be an element (the live caption of the Models section).
export const sec = (title, caption, wide, ...kids) => h('div', `se-sec${wide === true ? ' wide' : ''}`,
  h('div', 'se-sec-h', h('h4', 'se-sec-t', title), typeof caption === 'string' || !caption ? h('p', 'se-sec-c', caption ?? '') : caption),
  h('div', 'se-sec-b', ...kids));
// One label-left field-right row with its thin divider.
export const rowOf = (label, ...fields) => h('div', 'se-row', h('span', 'se-l', label), h('div', 'se-f', ...fields));
// The connstyle footer rule: a dialog's own SAVE is ghost and disabled while its form is clean, lit
// and enabled from the first edit on. renderFoot holds the same rule for the guarded dialogs; a
// dialog with a hand-built footer calls this from its dirty tracking.
export const saveSync = (btn, dirty) => { btn.disabled = !dirty; btn.className = `btn${dirty ? ' pri' : ''}`; };
// One read-only value row (the Facts and About sections): the value in the shared bright data style.
export const valOf = (label, value, title) => {
  const row = rowOf(label, h('span', 'se-v', value ?? ''));
  if (title) row.title = title;
  return row;
};
// One seconds field of the Settings forms (the Connections-style restyle): the uniform 84 px box with
// the muted unit "s" inside at its left and the right-aligned mono value, the preset chips right of it,
// and the plain-word rule in the row's second grid line only while the value is invalid - nothing sits
// under a valid field. `emptyOk` lets an empty field mean "no override" (the Runners fields); `onCheck`
// hears every check (the rule text, or null when the value is back to valid) so the caller keeps its
// SAVE-blocking map in sync; `onChange` hears every value, chip clicks included.
export function secsField({ label, lo, hi, value = '', placeholder = '', emptyOk = false, minAttr, presets = [], onChange, onCheck }) {
  const inp = Object.assign(document.createElement('input'), { type: 'number', min: String(minAttr ?? lo), step: 'any', value: String(value), placeholder: String(placeholder), className: 'inp-num' });
  inp.setAttribute('aria-label', label);
  const rule = h('div', 'f-rule');
  const chips = h('span', 'pchips');
  const chipEls = presets.map((p) => { const b = h('button', 'pchip', String(p)); b.type = 'button'; b.dataset.v = String(p); chips.append(b); return b; });
  const sync = () => { for (const b of chipEls) b.classList.toggle('on', inp.value.trim() !== '' && Number(inp.value) === Number(b.dataset.v)); };
  const chk = () => {
    const n = Number(inp.value);
    const empty = inp.value.trim() === '';
    const bad = emptyOk ? !empty && (!Number.isFinite(n) || n < lo || n > hi) : (empty || !Number.isFinite(n) || n < lo || n > hi);
    rule.textContent = bad ? `${label} must be a number of seconds from ${lo} to ${hi}.` : '';
    rule.classList.toggle('err', bad);
    onCheck?.(bad ? rule.textContent : null);
  };
  inp.oninput = () => { onChange?.(inp.value); chk(); sync(); }; // no rebuild: the rule and the chips update in place, the input keeps its focus
  for (const b of chipEls) b.onclick = () => { inp.value = b.dataset.v; onChange?.(inp.value); chk(); sync(); };
  chk();
  sync();
  return h('div', 'se-row', h('span', 'se-l', label), h('div', 'se-f', h('div', 'numwrap', inp, h('span', 'unit', 's')), chips), rule);
}

// Detail tabs: click only (plain Tab order, no roving). tabs = [{ id?, label, count?, disabled? }],
// `on` is the active id (or label); the panel itself is the caller's element with role=tabpanel.
export function tabsRow(tabs, on, onSelect) {
  const row = h('div', 'dtabs');
  row.setAttribute('role', 'tablist');
  for (const t of tabs ?? []) {
    const id = t.id ?? t.label, on_ = id === on;
    const b = h('button', `dtab${on_ ? ' on' : ''}`, t.label);
    b.type = 'button';
    if (t.disabled) b.disabled = true; // a seat that states a fact, never a click target
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(on_));
    b.dataset.tab = id;
    if (t.count != null) b.append(h('span', 'dtab-n', String(t.count)));
    b.onclick = () => onSelect?.(id);
    row.append(b);
  }
  return row;
}

// Dashed centred box: title, muted lines, an optional mono path, an ask button and a docs link.
export function emptyState({ title, lines = [], path = '', docsHref = '', askText = '', onAsk }) {
  const box = h('div', 'empty-state', h('div', 'es-title', title));
  for (const l of lines) box.append(h('p', 'es-line', l));
  if (path) box.append(h('p', 'es-path', path));
  const acts = h('div', 'es-acts');
  if (docsHref) {
    const a = h('a', 'btn quiet', 'Docs');
    a.href = docsHref;
    a.target = '_blank';
    a.rel = 'noopener';
    acts.append(a);
  }
  if (askText) {
    const b = h('button', 'btn pri', askText);
    b.type = 'button';
    b.onclick = () => onAsk?.();
    acts.append(b);
  }
  if (acts.childNodes.length) box.append(acts);
  return box;
}

// ---- the frame: opener memory, focus return, guards ----
const openers = new WeakMap(); // dialog -> { el, fk, panel } of what opened it
const guards = new WeakMap(); // dialog -> { model } | { tabs, active }
const framed = new WeakSet(); // dialogs whose listeners are wired

const countOf = (dlg) => {
  const g = guards.get(dlg);
  if (!g) return 0;
  if (g.tabs) return g.tabs.reduce((n, t) => n + (t.model.count?.() ?? 0), 0);
  return g.model?.count?.() ?? 0;
};

function refocus(dlg) {
  const o = openers.get(dlg);
  if (o?.el?.isConnected) return void o.el.focus();
  if (o?.fk && o.panel != null) document.querySelector(`section.pn[data-panel="${CSS.escape(o.panel)}"] [data-fk="${CSS.escape(o.fk)}"]`)?.focus();
  else $('dinput').focus();
}

function footOf(dlg) {
  let f = dlg.querySelector(':scope > .dlg-foot');
  if (!f) {
    f = h('div', 'dlg-foot');
    dlg.append(f);
  }
  return f;
}

const nextBtn = (model) => {
  const b = h('button', 'dlg-next', 'Next change');
  b.type = 'button';
  b.onclick = () => model.next?.();
  return b;
};

// The normal footer: the change counter and "Next change" on the left, the model's save line under
// them, CANCEL and SAVE & CLOSE on the right while there are changes; a clean dialog shows one active
// Close instead (nothing to save, the close bar still asks while another tab holds changes). SAVE is
// the primary button; a model may also carry an amber env note that says what a save will do (Q8-A).
// The save lands, then the dialog closes, and only the dirty close bar can stop it when another tab
// still holds changes.
function renderFoot(dlg) {
  const g = guards.get(dlg);
  dlg.querySelector(':scope > .dlg-dim')?.remove(); // the guard's overlay goes with the guard bar
  if (!g) return; // no guard: the dialog keeps the footer it built itself; footOf must not run here, it would append an empty strip to the footer-less archived dialog on every close
  const f = footOf(dlg);
  f.classList.remove('guard');
  const countText = (n) => (n === 1 ? '1 unsaved change' : `${n} unsaved changes`);
  const left = h('div', 'dlg-left'), right = h('div', 'dlg-right');
  const closeFoot = () => { // the clean footer: one active Close, closeDlg still asks while another tab holds changes
    const close = h('button', 'btn', 'Close');
    close.type = 'button';
    close.onclick = () => closeDlg(dlg);
    right.append(close);
    f.replaceChildren(left, right);
  };
  if (g.tabs) {
    const t = g.tabs[g.active ?? 0], m = t?.model, n = m?.count?.() ?? 0;
    if (!n) return closeFoot();
    const row = h('div', 'dlg-lrow');
    row.append(h('span', 'dlg-count', `${t.label}: ${countText(n)}`), nextBtn(m));
    left.append(row);
    const line = m?.saveLine?.();
    if (line) left.append(h('span', 'dlg-saveline', line));
    const envTxt = m?.envNote?.();
    if (envTxt) right.append(h('span', 'dlg-envnote', envTxt));
    const cancel = h('button', 'btn', 'Cancel'), save = h('button', 'btn pri', 'Save & Close'); // Q11: the per-tab footer saves just its tab, and the save closes the dialog
    cancel.type = save.type = 'button';
    cancel.onclick = () => { m?.discard?.(); renderFoot(dlg); };
    save.onclick = () => busyClick(save, async () => {
      if (!(await m?.save())) return; // a model may name its own save word (the Squad tab's override notice, a success note, not the error toast)
      note(m?.saveNote?.() ?? 'Saved');
      if (countOf(dlg) > 0) return dirtyBar(dlg); // another tab is still dirty: the close ask decides, a save never drops its edits
      dlg.close();
    });
    save.disabled = m?.valid ? !m.valid() : false; // a model may report a field that fails its check
    right.append(cancel, save);
    f.replaceChildren(left, right);
  } else {
    const m = g.model, n = m?.count?.() ?? 0;
    if (!n) return closeFoot(); // the clean and the empty dialog alike: one Close, nothing to save
    const row = h('div', 'dlg-lrow');
    row.append(h('span', 'dlg-count', countText(n)), nextBtn(m));
    left.append(row);
    const line = m?.saveLine?.();
    if (line) left.append(h('span', 'dlg-saveline', line));
    const envTxt = m?.envNote?.();
    if (envTxt) right.append(h('span', 'dlg-envnote', envTxt));
    const cancel = h('button', 'btn', 'Cancel'), save = h('button', 'btn pri', 'Save & Close');
    cancel.type = save.type = 'button';
    cancel.onclick = () => { if (countOf(dlg) > 0) return dirtyBar(dlg); m?.discard?.(); dlg.close(); };
    save.onclick = () => busyClick(save, async () => { if (await m?.save()) { dlg.close(); note('Saved'); } });
    save.disabled = m?.valid ? !m.valid() : false; // a model may report a field that fails its check
    right.append(cancel, save);
    f.replaceChildren(left, right);
  }
}

// The dirty close bar: closing a dirty dialog (X, Escape, Cancel, backdrop) shows it instead of
// closing. The bar names the edited fields (the model's names list, or the dirty tab labels), the
// body dims under an overlay while the bar itself stays amber and active (Q10).
function dirtyBar(dlg) {
  const g = guards.get(dlg), f = footOf(dlg), n = countOf(dlg);
  const labels = g.tabs
    ? g.tabs.filter((t) => (t.model.count?.() ?? 0) > 0).map((t) => t.label)
    : g.model?.names?.() ?? [];
  const head = labels.length
    ? `Unsaved changes in ${labels.length < 2 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`}.`
    : 'Unsaved changes.';
  const discard = h('button', 'btn warn', 'Discard'), keep = h('button', 'btn pri', 'Keep editing');
  discard.type = keep.type = 'button';
  discard.onclick = () => {
    if (g.tabs) for (const t of g.tabs) t.model.discard?.();
    else g.model?.discard?.();
    dlg.close();
  };
  keep.onclick = () => renderFoot(dlg);
  f.replaceChildren(
    h('div', 'dlg-left', h('strong', 'dlg-dirty-t', head), h('span', 'dlg-dirty-n', ` ${n === 1 ? '1 change' : `${n} changes`} will be lost if you close now`)),
    h('div', 'dlg-right', discard, keep),
  );
  f.classList.add('guard');
  dlg.append(h('div', 'dlg-dim'));
}

// show() is no close watcher: Escape never reaches a non-modal dialog. One stack of the open ones,
// oldest first, and one listener: an Escape closes only the top-most, and never while a modal dialog
// owns the key (the modal closes itself and the stack keeps its order for the next press). Only when
// no dialog owns the key does the event reach the idle hooks (a docked feature that wants Escape
// back, the docs dialog): the first hook that returns true takes the key, an unhandled one falls
// through to the page's own Escape fallbacks.
const nonModals = [];
const idleEsc = [];
export const onIdleEscape = (fn) => { idleEsc.push(fn); return () => { const i = idleEsc.indexOf(fn); if (i >= 0) idleEsc.splice(i, 1); }; };
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  // The splice of a closed dialog runs on its close event, which the spec queues as a task: a dock
  // and a quick reopen can leave a closed entry at the top, and closing it again is a silent no-op
  // that eats the Escape. Drop every closed entry before the stack is read.
  for (let i = nonModals.length - 1; i >= 0; i--) if (!nonModals[i].open) nonModals.splice(i, 1);
  if (document.querySelector('dialog:modal')) return;
  if (nonModals.length) {
    ev.stopImmediatePropagation(); // the top-most non-modal takes the Escape: the chat panel behind it must not also close
    nonModals.at(-1)?.close();
    return;
  }
  for (const fn of [...idleEsc]) if (fn(ev) === true) { ev.stopImmediatePropagation(); ev.preventDefault(); return; }
  // unhandled: no stopPropagation, so the page's own fallbacks (the chat panel close) still run
});

// Opens the dialog and remembers the opener for the focus return (P6). Default opener: what has the
// focus now (a menu item hands the focus back before its action runs, so this is the gear or the
// clicked control).
export function openDlg(dlg, { opener, nonModal = false } = /** @type {{ opener?: Element | null, nonModal?: boolean }} */ ({})) {
  const op = opener ?? document.activeElement;
  openers.set(dlg, { el: op, fk: op?.dataset?.fk ?? '', panel: op?.closest?.('section.pn')?.dataset?.panel ?? '' });
  if (!framed.has(dlg)) {
    framed.add(dlg);
    dlg.addEventListener('close', () => { renderFoot(dlg); refocus(dlg); });
    dlg.addEventListener('cancel', (ev) => { if (countOf(dlg) > 0) { ev.preventDefault(); dirtyBar(dlg); } });
    dlg.addEventListener('pointerdown', (ev) => { // a click on the backdrop: close a clean guarded dialog, hold a dirty one
      if (ev.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) return;
      if (!guards.has(dlg)) return;
      if (countOf(dlg) > 0) dirtyBar(dlg);
      else dlg.close();
    });
  }
  if (!dlg.open) {
    // nonModal (the ask dialog, the md viewer): show() paints no backdrop and never closes on an outside
    // click; its dialog focusing steps still grab the focus, so give back what the user had
    if (nonModal) {
      const ae = document.activeElement;
      dlg.show();
      if (ae instanceof HTMLElement && ae !== dlg) ae.focus();
      if (!dlg.dataset.escWired) { // once per dialog: drop it from the Escape stack when it closes
        dlg.dataset.escWired = '1';
        // A reopen can land before the close event's task runs: the entry then belongs to the new
        // session and must stay, so the splice only takes a dialog that is still closed.
        dlg.addEventListener('close', () => { if (dlg.open) return; const i = nonModals.indexOf(dlg); if (i >= 0) nonModals.splice(i, 1); });
      }
      const at = nonModals.indexOf(dlg); // the reopened dialog moves to the top, its stale seat with it
      if (at >= 0) nonModals.splice(at, 1);
      nonModals.push(dlg);
    } else dlg.showModal();
  }
}

// Closes the dialog, or holds it open with the dirty close bar when a guard sees changes.
function closeDlg(dlg) {
  if (countOf(dlg) > 0) return dirtyBar(dlg);
  dlg.close();
}

// One form, one footer (the standalone global dialogs). model = { count(), discard(), save(), next(), valid?(),
// names?() (the edited field labels, for the dirty bar), saveLine?() (a line under the counter while a save
// would change stored files), envNote?() (the amber note next to Save, Q8-A) }. A clean model shows the
// Close-only footer, a dirty one Cancel and Save & Close.
export function guardDlg(dlg, model) {
  guards.set(dlg, { model });
  renderFoot(dlg);
}

// Per-tab saving (Workspace setup, C8). tabs = [{ label, model }]; the returned controller sets the
// active tab and redraws the footer. The footer's Save & Close saves the active tab, then closes the
// dialog (the dirty close bar holds it while another tab still holds changes). A tab model may carry
// saveNote(): the word its own successful save notes, in place of the generic "Saved" (the Squad
// tab's override notice).
export function guardTabs(dlg, tabs) {
  const g = { tabs, active: 0 };
  guards.set(dlg, g);
  renderFoot(dlg);
  return {
    setActive(i) {
      g.active = i;
      renderFoot(dlg);
    },
    redraw: () => renderFoot(dlg),
  };
}

Object.assign(ui, { closeDlg });
// The close cross of every dialog: closeDlg consults the dirty guard. The wiring lives here, not in
// toast.js, because util/ must not import upward (the import-cycles test).
document.querySelectorAll('.dlg-x').forEach((b) => { b.onclick = () => closeDlg(b.closest('dialog')); });
