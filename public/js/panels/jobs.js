import { loadRunnerSources, openRunnerSources } from '../runners.js';
import { menu } from '../menu.js';
import { colHead, COLS } from './columns.js';
import { hm, JOB_END, jobChangeTime, jobKey, jobOrder, jobRow, jobRows, runnerSrcLabel, jobStale, pdrag, pnBtn, setPdrag } from './jobrows.js';
import { hotRows, runnerSrcList, replaying, rowSeen, WS, wsRunnerSources } from '../state.js';
import { $, arr, h } from '../util/dom.js';

// The runner source tabs of the panel: names in tab order, the visible ones, the open one. Shared by render() and colsId().
function jobTabs(rows, ui) {
    const rowNames = new Set(rows.map((r) => r.source)), approved = new Set(runnerSrcList.filter((p) => p.status === 'approved').map((p) => p.name));
    const added = arr(ui.added).filter((n) => !runnerSrcList.length || approved.has(n) || rowNames.has(n)); // a runner source that lost approval or is gone drops out (not before /runner-sources has loaded)
    const names = [...new Set([...rowNames, ...added])].sort(), saved = arr(ui.tabOrder).filter((n) => names.includes(n)), runnerSrcs = [...saved, ...names.filter((n) => !saved.includes(n))], tabbed = runnerSrcs.length > 1;
    // Closing a tab only hides it (`closedTabs`): the runner source is still polled and watched. `added` = tabs of approved runner sources without rows here, opened with "+".
    const hid = arr(ui.closedTabs).filter((n) => runnerSrcs.includes(n)), vis = runnerSrcs.filter((n) => !hid.includes(n)).length ? runnerSrcs.filter((n) => !hid.includes(n)) : runnerSrcs; // never nothing visible
    const sel = vis.includes(ui.tab) ? ui.tab : vis[0];
  return { rowNames, added, runnerSrcs, tabbed, hid, vis, sel };
}
export const jobs = {
  rank: 10,
  // Column widths, order and hidden columns are kept per runner source: with tabs the open source has its own key, a single source keeps the panel's.
  colsId(data, ui, panelId) { const t = jobTabs(jobRows(data), ui); return t.tabbed ? `${panelId}@${t.sel}` : panelId; },
  summary(data, status) {
    const rows = jobRows(data), n = (f) => rows.filter(f).length, st = jobStale(data, status);
    const parts = [[n((r) => r.state === 'running' || r.state === 'queued'), 'running'], [n((r) => r.state === 'waiting'), 'waiting'], [n((r) => r.state === 'failed'), 'failed'], [n((r) => r.pending), 'checking'], [n((r) => r.state === 'unknown' && !r.pending), 'unknown'], [n((r) => r.state === 'done' || r.state === 'stopped'), 'done']].filter(([c]) => c).map(([c, l]) => `${c} ${l}`);
    if (st.bad.size || st.all || st.changed.size || st.marked.size) parts.push('stale');
    return parts.join(' · ') || 'no jobs';
  },
  meta(data, status) { // runner source name (when exactly one) and the last check time, shown while expanded
    const names = new Set([...jobRows(data).map((r) => r.source), ...(Array.isArray(status?.detail) ? status.detail.map((d) => d?.source) : [])].filter(Boolean));
    return [names.size === 1 && [...names][0], hm(status?.at) && `checked ${hm(status.at)}`].filter(Boolean).join(' · ');
  },
  collapsed: (data) => !jobRows(data).some((r) => !JOB_END.has(r.state) || r.state === 'failed'), // anything running, waiting or failed keeps it open
  stale(data, status) { const s = jobStale(data, status); return !!(s.bad.size || s.all || s.changed.size || s.marked.size); },
  buttons(data, status, act, ctx) {
    return [
      !ctx.collapsed && ctx.ui.order?.length && pnBtn('Reset order', () => { hotRows.clear(); ctx.setUi({ order: undefined }); ctx.rerender(); }),
      pnBtn('↻', () => act('refresh'), 'Check now'),
      !ctx.collapsed && jobRows(data).some((r) => JOB_END.has(r.state) && !r.source.startsWith('@')) && pnBtn('Clear done', () => act('clear')),
    ].filter(Boolean);
  },
  render(el, data, status, act, ctx) {
    const rows = jobRows(data), st = jobStale(data, status);
    const notes = [];
    for (const [name, d] of st.bad) {
      const needs = [].concat(runnerSrcList.find((p) => p.name === name)?.needs ?? []).filter(Boolean);
      notes.push(h('div', 'pn-note', `${name} stale since ${hm(d.at)}${d.error ? `: ${d.error}.` : '.'}${needs.length && ['auth', 'network'].includes(d.errorKind) ? ` Needs: ${needs.join(', ')}.` : ''}`));
    }
    for (const [name, why] of st.marked) notes.push(h('div', 'pn-note', `${name}: ${why}`));
    for (const d of Array.isArray(status?.detail) ? status.detail : []) if (d?.outdated) notes.push(h('div', 'pn-note', `${d.source}: ${d.outdated}`));
    if (st.all) notes.push(h('div', 'pn-note', `Check failed${status.error ? `: ${status.error}` : ''}`));
    for (const name of st.changed) { const n = h('div', 'pn-note', `${name} files changed.`); n.append(pnBtn('Approve again', () => openRunnerSources())); notes.push(n); }
    if (!status && !replaying && rows.length) notes.push(h('div', 'pn-note', 'Not checked since restart'));
    const keys = () => ordered.map(jobKey), ordered = jobOrder(rows, st, ctx.ui.order);
    // One sub-tab per runner source when there are several. Rows are only filtered: the order, the drop keys and CLEAR DONE stay panel-wide.
    const { added, runnerSrcs, tabbed, hid, vis, sel } = jobTabs(rows, ctx.ui);
    let shown = ordered, host = el;
    const last = (n) => Math.max(0, ...rows.filter((r) => r.source === n).map((r) => Date.parse(r.changedAt) || 0)); // newest server-stamped state change of that runner source (no local clock: it would beat `seen` on every reload)
    const seen = Object.fromEntries(runnerSrcs.filter((n) => ctx.ui.seen?.[n] !== undefined).map((n) => [n, ctx.ui.seen[n]])); // runner sources that are gone drop out
    for (const n of runnerSrcs) if (seen[n] === undefined || n === sel) seen[n] = last(n); // first sight and the open tab count as seen, also in the single-runner-source view
    const patch = {};
    $('tip').hidden = true; // the redraw replaces the "+" a tip may belong to
    if (runnerSrcs.length && JSON.stringify(seen) !== JSON.stringify(ctx.ui.seen ?? {})) patch.seen = seen;
    if (ctx.ui.tabOrder && JSON.stringify(runnerSrcs) !== JSON.stringify(arr(ctx.ui.tabOrder))) patch.tabOrder = runnerSrcs; // vanished runner sources drop out, new ones sit at the end
    if (ctx.ui.closedTabs && JSON.stringify(hid) !== JSON.stringify(ctx.ui.closedTabs)) patch.closedTabs = hid;
    if (ctx.ui.added && JSON.stringify(added) !== JSON.stringify(ctx.ui.added)) patch.added = added;
    if (tabbed && sel !== ctx.ui.tab) patch.tab = sel; // the saved tab is gone: keep what is shown
    if (Object.keys(patch).length) ctx.setUi(patch);
    if (tabbed) {
      const pick = (n) => { ctx.setUi({ tab: n, seen: { ...seen, [n]: last(n) } }); ctx.rerender(); };
      const bar = h('div', 'jt-bar'), tl = h('div', 'jt-tabs'); tl.setAttribute('role', 'tablist'); tl.setAttribute('aria-label', 'Runner sources');
      tl.addEventListener('wheel', (ev) => { if (!ev.deltaY || tl.scrollWidth <= tl.clientWidth) return; ev.preventDefault(); tl.scrollLeft += ev.deltaY; }, { passive: false }); // the strip has no scrollbar: the wheel scrolls it sideways like the workspace tabs
      const closeTab = (n) => {
        if (vis.length < 2) return;
        const i = vis.indexOf(n), next = n === sel ? vis[i + 1] ?? vis[i - 1] : sel; // the neighbour takes over; an unseen change in the closed tab stays unseen (the "+" keeps its dot) until it is opened again
        ctx.setUi({ closedTabs: [...hid, n], tab: next, seen: { ...seen, [next]: last(next) } }); ctx.rerender();
      };
      const tabMenu = (ev, n) => menu(ev, [vis.length < 2 ? ['Close tab (last one)', null, false, 'The last open tab cannot be closed'] : ['Close tab', () => { closeTab(n); el.querySelector('.jt.on')?.focus(); }]]);
      for (const n of vis) {
        const mine = rows.filter((r) => r.source === n), nf = mine.filter((r) => r.state === 'failed').length, nr = mine.filter((r) => r.state === 'running' || r.state === 'queued').length;
        const hot = n !== sel && last(n) > (ctx.ui.seen?.[n] ?? Infinity);
        const b = h('button', `jt${n === sel ? ' on' : ''}${hot ? ' chg' : ''}`, h('span', 'jt-n', runnerSrcLabel(n)), nf > 0 && h('span', 'jt-f', `✕${nf}`), nr > 0 && h('span', 'jt-r', `▶${nr}`));
        b.type = 'button'; b.dataset.fk = `t:${n}`; b.dataset.tab = n; b.id = `jt-${runnerSrcs.indexOf(n)}`; b.setAttribute('aria-controls', 'jt-panel');
        b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(n === sel)); b.tabIndex = n === sel ? 0 : -1;
        b.setAttribute('aria-label', `${runnerSrcLabel(n)}${nf ? `, ${nf} failed` : ''}${nr ? `, ${nr} running` : ''}${hot ? ', changed' : ''}`);
        b.onclick = () => pick(n);
        const move = (ks, from, to) => { const o = ks.filter((k) => k !== from); o.splice(to, 0, from); return o; };
        b.draggable = true; // a drag is no click: the open tab stays as it is
        b.ondragstart = (ev) => { setPdrag({ key: n, panelId: ctx.panelId, tab: true }); ev.dataTransfer.setData('text/plain', n); ev.dataTransfer.effectAllowed = 'move'; };
        b.ondragover = (ev) => {
          if (!pdrag?.tab || pdrag.panelId !== ctx.panelId || pdrag.key === n) return;
          ev.preventDefault(); bar.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
          b.classList.add(ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2 ? 'drop-after' : 'drop-before');
        };
        b.ondrop = (ev) => {
          ev.preventDefault();
          if (!pdrag?.tab || pdrag.key === n) return;
          const from = pdrag.key, o = runnerSrcs.filter((k) => k !== from), after = ev.clientX > b.getBoundingClientRect().left + b.offsetWidth / 2;
          o.splice(o.indexOf(n) + (after ? 1 : 0), 0, from);
          setPdrag(null); ctx.setUi({ tabOrder: o }); ctx.rerender();
        };
        b.ondragend = () => { setPdrag(null); ctx.rerender(); };
        b.oncontextmenu = (ev) => tabMenu(ev, n);
        b.onkeydown = (ev) => {
          if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) { const r = b.getBoundingClientRect(); tabMenu({ preventDefault() { ev.preventDefault(); }, stopPropagation() {}, clientX: r.left, clientY: r.bottom }, n); return; }
          if (ev.key === 'Delete') { ev.preventDefault(); closeTab(n); el.querySelector('.jt.on')?.focus(); return; }
          if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { // Alt+Arrow moves the tab among the visible ones, focus stays on it
            ev.preventDefault();
            const i = vis.indexOf(n), j = i + (ev.key === 'ArrowLeft' ? -1 : 1);
            if (j < 0 || j >= vis.length) return;
            ctx.setUi({ tabOrder: move(runnerSrcs, n, runnerSrcs.indexOf(vis[j])) }); ctx.rerender(); el.querySelector(`[data-tab="${CSS.escape(n)}"]`)?.focus();
            return;
          }
          const i = vis.indexOf(n), j = { ArrowRight: (i + 1) % vis.length, ArrowLeft: (i + vis.length - 1) % vis.length, Home: 0, End: vis.length - 1 }[ev.key];
          if (j === undefined) return;
          ev.preventDefault(); pick(vis[j]); el.querySelector(`[data-tab="${CSS.escape(vis[j])}"]`)?.focus(); // the redraw moved focus off the tab that was pressed: put it on the new one
        };
        tl.append(b);
      }
      // "+" lists approved runner sources (and any with rows here) that have no open tab; a dot says a hidden one changed.
      const allow = wsRunnerSources.get(WS), cands = () => [...new Set([...runnerSrcList.filter((p) => p.status === 'approved' && (!allow?.length || allow.includes(p.name))).map((p) => p.name), ...runnerSrcs])].filter((n) => !vis.includes(n)).sort();
      const dot = cands().some((n) => hid.includes(n) && last(n) > (ctx.ui.seen?.[n] ?? Infinity)); // same test as `lit` below
      const none = !cands().length, add = h('button', `jt-add${dot ? ' chg' : ''}`, '+'); add.type = 'button'; add.dataset.fk = 'jt-add'; add.setAttribute('aria-haspopup', 'menu');
      const TIP_NONE = 'No other runner sources to add. Ask the agent to create one.';
      if (none) { add.setAttribute('aria-disabled', 'true'); add.dataset.tip = TIP_NONE;
        const tipShow = () => { const t = $('tip'), r = add.getBoundingClientRect(); t.textContent = TIP_NONE; t.hidden = false; t.style.left = `${Math.max(8, Math.min(r.right - 230, innerWidth - 238))}px`; t.style.top = `${r.bottom + 6}px`; }, tipHide = () => { $('tip').hidden = true; };
        add.onmouseenter = add.onfocus = tipShow; add.onmouseleave = add.onblur = tipHide; add.setAttribute('aria-label', `Add runner source tab. ${TIP_NONE}`); } // aria-disabled keeps it focusable, so the tip shows on focus too; the tip is a fixed `#tip` element, a panel body would clip a CSS one
      else { add.title = 'Add runner source tab'; add.setAttribute('aria-label', `Add runner source tab${dot ? ', a hidden one changed' : ''}`); }
      const lit = (n) => hid.includes(n) && last(n) > (ctx.ui.seen?.[n] ?? Infinity);
      const addTab = (n) => { ctx.setUi({ closedTabs: hid.filter((x) => x !== n), added: [...new Set([...added, n])], tab: n, seen: { ...seen, [n]: last(n) } }); ctx.rerender(); el.querySelector('.jt.on')?.focus(); };
      add.onclick = async () => {
        if (none) return;
        const r = add.getBoundingClientRect(); await loadRunnerSources(); // a fresh list: the cached one can be 30 s old
        const cand = cands();
        menu({ preventDefault() {}, stopPropagation() {}, clientX: r.right - 200, clientY: r.bottom }, cand.length ? cand.map((n) => [runnerSrcLabel(n) + (lit(n) ? ' ●' : ''), () => addTab(n)]) : [['No other runner sources', null, false, 'Approve a runner source to add it here']]);
      };
      bar.append(tl, add);
      el.append(bar); // moved below the notes at the end
      shown = ordered.filter((r) => r.source === sel);
      host = h('div', 'jt-panel'); host.id = 'jt-panel'; host.setAttribute('role', 'tabpanel'); host.setAttribute('aria-labelledby', `jt-${runnerSrcs.indexOf(sel)}`);
      if (!shown.length) host.append(h('div', 'pn-note jt-empty', `No jobs from ${runnerSrcLabel(sel)} yet.`));
    }
    const ul = h('ul', 'pn-list');
    const clear = () => ul.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    const stale = (r) => st.bad.has(r.source) || st.changed.has(r.source) || st.marked.has(r.source) || st.all;
    for (const r of shown) {
      const key = jobKey(r), manual = !!ctx.ui.order?.length, sn = (jobChangeTime(r), rowSeen.get(key));
      if (sn.turned) { sn.turned = false; if (manual && r.state === 'failed' && sn.fresh) hotRows.add(`${key}@${sn.t}`); } // only a live turn to failed, not an old failure seen after a reload
      const li = jobRow(r, { key, multi: false, act, stale: stale(r), hot: manual && r.state === 'failed' && hotRows.has(`${key}@${sn.t}`) });
      if (!sn.shown) { sn.shown = true; if (!replaying && sn.fresh) li.classList.add('new'); }
      li.ondragstart = (ev) => { if (ev.target !== li) return; setPdrag({ key, panelId: ctx.panelId }); ev.dataTransfer.setData('text/plain', key); ev.dataTransfer.effectAllowed = 'move'; };
      li.ondragover = (ev) => {
        if (!pdrag || pdrag.tab || pdrag.panelId !== ctx.panelId || pdrag.key === key) return;
        ev.preventDefault(); clear();
        li.classList.add(ev.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2 ? 'drop-after' : 'drop-before');
      };
      li.ondrop = (ev) => {
        ev.preventDefault();
        if (!pdrag || pdrag.tab || pdrag.key === key) return;
        const from = pdrag.key, ks = keys().filter((k) => k !== from), after = ev.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
        ks.splice(ks.indexOf(key) + (after ? 1 : 0), 0, from);
        for (const k of [...hotRows]) if (k.startsWith(`${from}@`)) hotRows.delete(k); // only the dragged row's highlight ends
        setPdrag(null);
        ctx.setUi({ order: ks });
        ctx.rerender();
      };
      li.ondragend = () => { setPdrag(null); clear(); ctx.rerender(); };
      ul.append(li);
    }
    host.append(ul);
    el.append(...notes, ...(tabbed ? [el.querySelector('.jt-bar'), host] : [ul]));
    colHead(el, ctx, COLS.jobs);
  },
};
