import { h } from '../util/dom.js';
import { pdrag, setPdrag } from './jobrows.js';
import { inSlots, nudge, regroup, reorder } from './metrics-model.js';

// Drag and keyboard reordering of the Metrics panel, the pattern of the job rows (jobs.js): the module-wide `pdrag` also makes renderPanels() hold back every redraw until the drop, so a poll never drops the dragged element.
// With a `group` (headers on) shown() holds only the ids of that group and full() is the whole saved order: the moved ids go back into their own slots, so the groups keep their order. A drop on a tile of another group moves the whole group to that group's edge (regroup): a group never splits, but it can hop over its neighbours.
// kind 's': a source card, dragged by its overlay grip (no separate grab element); 'm': a metric tile or row, dragged as a whole. scope: the source name for metrics. shown() / saved(): the ids on screen in order and the saved ids; save(ids) stores the new list and redraws. keys false (the Metrics tab of Workspace setup): no Alt+Arrow keyboard move; cls/title/aria restyle the handle; hold false there: its body draws only from user actions, and the hold's pointerup rerender would eat a click on a control inside the row.
export function dragItem({ kind, box, grab = null, key, scope, group, label, shown, saved, full, save, ctx, keys = true, cls = 'mo', title = '', aria = '', hold = true }) {
  const fk = `mo:${kind}:${scope ?? ''}/${key}`;
  const near = (d) => d?.mo && d.panelId === ctx.panelId && d.kind === kind && d.scope === scope; // the same list: the group may differ, a cross-group drop is a group hop
  const put = (moved) => (moved && full ? inSlots(full(), shown(), moved) : moved); // moved: shown() reordered
  // the whole document: one drag has one drop mark at a time, and the Workspace setup rows sit outside any .ms-list, split over two panes
  const clear = () => document.querySelectorAll('.mo-before, .mo-after').forEach((x) => x.classList.remove('mo-before', 'mo-after'));
  // tiles of a wide card sit in a grid: the half is left/right there, top/bottom in a single column
  const after = (ev) => { const r = box.getBoundingClientRect(); return kind === 'm' && getComputedStyle(box.parentElement).display === 'grid' ? ev.clientX > r.left + r.width / 2 : ev.clientY > r.top + r.height / 2; };
  const handle = h('button', cls);
  handle.type = 'button'; handle.dataset.fk = fk; handle.title = title || 'Drag to reorder, or press Alt and an arrow key';
  handle.setAttribute('aria-label', aria || `Move ${label}: Alt and an arrow key`);
  if (keys) handle.onkeydown = (ev) => {
    const dir = !ev.altKey ? 0 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : 0;
    if (!dir) return;
    ev.preventDefault(); ev.stopPropagation();
    const ids = put(nudge(shown(), full ? [] : saved(), key, dir));
    if (!ids) return;
    save(ids);
    document.querySelector(`#panels [data-panel="${CSS.escape(ctx.panelId)}"] [data-fk="${CSS.escape(fk)}"]`)?.focus();
  };
  const g = grab ?? handle; // no grab element given: the handle itself is the drag surface (the card grip of the Metrics panel)
  g.draggable = true;
  // a poll that redraws between the press and dragstart would drop the pressed element and the drag would never start: hold the redraws from the press (pdrag is set for real at dragstart). A press on a control inside the row (not on the grip) starts no drag: the hold's pointerup rerender would eat the control's own click.
  if (hold) g.addEventListener('pointerdown', (ev) => {
    if (ev.button || pdrag) return;
    const b = ev.target instanceof Element ? ev.target.closest('button') : null;
    if (b && !b.classList.contains('mo')) return;
    const hold = {};
    setPdrag(hold);
    document.addEventListener('pointerup', () => { if (pdrag === hold) { setPdrag(null); ctx.rerender(); } }, { once: true });
  });
  g.ondragstart = (ev) => {
    ev.stopPropagation();
    setPdrag({ mo: true, kind, key, scope, group, ids: shown(), panelId: ctx.panelId });
    ev.dataTransfer.setData('text/plain', key); ev.dataTransfer.effectAllowed = 'move';
    if (kind === 's') ev.dataTransfer.setDragImage(box, 14, 14);
    setTimeout(() => box.classList.add('mo-drag'), 0); // after the browser took the drag image
  };
  g.ondragend = () => { setPdrag(null); clear(); box.classList.remove('mo-drag'); ctx.rerender(); };
  box.ondragover = (ev) => {
    if (!near(pdrag)) { if (pdrag?.mo && pdrag.panelId === ctx.panelId) clear(); return; } // refused here: no mark left from the last target
    clear();
    if (pdrag.key === key) return;
    ev.preventDefault(); ev.stopPropagation();
    box.classList.add(after(ev) ? 'mo-after' : 'mo-before');
  };
  box.ondrop = (ev) => {
    if (!near(pdrag) || pdrag.key === key) return;
    ev.preventDefault(); ev.stopPropagation();
    const ids = pdrag.group !== undefined && pdrag.group !== group // headers on, another group: the group hops, the dragged id lands at the boundary
      ? regroup(full ? full() : shown(), pdrag.ids ?? shown(), shown(), pdrag.key, after(ev))
      : put(reorder(shown(), full ? [] : saved(), pdrag.key, key, after(ev)));
    setPdrag(null);
    if (ids) save(ids); else ctx.rerender();
  };
  return handle;
}
