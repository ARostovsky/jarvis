import { colHead, colsFor } from './columns.js';
import { hm, JOB_END, jobChangeTime, jobKey, jobOrder, jobRow, jobRows, runnerSrcLabel, jobStale, pnBtn, pdrag, setPdrag, tickDurAll } from './jobrows.js';
import { hotRows, runnerSrcList, replaying, rowSeen, WS } from '../state.js';
import { h } from '../util/dom.js';

// The runner filter of the Jobs header: one popover for the whole page, opened by the section's
// `button.jf`. The button exists only while two or more runners have rows: with none, or with one,
// there is nothing to choose. Every render stores the current items; while it is open the popover
// follows its button through redraws and rebuilds its list only when what it shows changed.
const jf = { el: null, btn: null, panel: null, sig: '', ctx: null, items: null, sel: null };
function jfEnsure() {
  if (jf.el) return;
  const el = jf.el = h('div', 'jf-pop');
  el.setAttribute('role', 'listbox'); el.setAttribute('aria-label', 'Runners'); el.hidden = true;
  document.body.append(el);
  el.addEventListener('keydown', (ev) => {
    const bs = [...el.querySelectorAll('button')], i = bs.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
    if (d !== undefined && bs.length) { ev.preventDefault(); bs[(i + d + bs.length) % bs.length].focus(); }
  });
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && jf.panel) { ev.stopPropagation(); jfClose(true); } }, true); // capture: the page's own Escape (leave the agent) must not also fire
  addEventListener('pointerdown', (ev) => { if (jf.panel && !el.contains(ev.target) && !jf.btn?.contains(ev.target)) jfClose(false); }, true);
  addEventListener('resize', () => { if (jf.panel) jfPlace(); });
}
function jfPlace() {
  const r = jf.btn.getBoundingClientRect(), el = jf.el;
  el.style.left = `${Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, r.bottom + 4 + el.offsetHeight > innerHeight - 4 ? r.top - 4 - el.offsetHeight : r.bottom + 4)}px`; // 4px gap under the trigger
}
function jfClose(refocus) {
  if (!jf.panel) return;
  const btn = jf.btn;
  jf.el.hidden = true; jf.panel = null; jf.btn = null; jf.sig = '';
  btn?.setAttribute('aria-expanded', 'false'); if (refocus) btn?.focus();
}
function jfBuild(focus) {
  const { ctx, items, sel } = jf;
  jf.el.replaceChildren(...items.map((it) => {
    const b = h('button', 'jf-it', h('span', 'jf-name', it.label), ...it.chips.map(([t, c]) => h('span', `chip ${c}`, t)), h('span', 'jf-sub', it.sub));
    b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String((it.name ?? null) === sel));
    b.onclick = () => { jfClose(false); ctx.setUi({ runner: it.name ?? undefined }); ctx.rerender(); };
    return b;
  }));
  jf.el.hidden = false;
  jf.sig = JSON.stringify([sel, items]);
  (focus !== null ? [...jf.el.querySelectorAll('button')][focus] : jf.el.querySelector('button'))?.focus();
  jfPlace();
}
// Called by every render with the fresh items; the button passes itself so an open popover can re-bind.
function jfSync(ctx, items, sel, btn) {
  jfEnsure();
  Object.assign(jf, { ctx, items, sel });
  const open = jf.panel === ctx.panelId;
  if (!btn) return open ? jfClose(false) : undefined;
  btn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  const focus = jf.el.contains(document.activeElement) ? [...jf.el.querySelectorAll('button')].indexOf(document.activeElement) : null;
  if (jf.btn !== btn) { const old = jf.btn; jf.btn = btn; old?.setAttribute('aria-expanded', 'false'); }
  const sig = JSON.stringify([sel, items]);
  if (sig !== jf.sig) { jf.sig = sig; jfBuild(focus); } else jfPlace();
}
// The state of one runner for the filter list: chips and the muted "mode, N jobs" tail.
function jfItem(name, rows, st, status) {
  const mine = rows.filter((r) => r.source === name), nf = mine.filter((r) => r.state === 'failed').length;
  const p = runnerSrcList.find((x) => x.name === name);
  const chips = [];
  if (st.bad.has(name) || st.changed.has(name) || st.marked.has(name)) chips.push(['stale', 'warn']);
  if (nf) chips.push([`${nf} failed`, 'crit']);
  if (!status) chips.push(['not checked', 'n']);
  if (st.changed.has(name) || /changed/.test(st.marked.get(name) ?? '')) chips.push(['changed', 'n']);
  if (Array.isArray(status?.detail) && status.detail.some((d) => d?.source === name && d.outdated)) chips.push(['outdated', 'n']);
  return { name, label: runnerSrcLabel(name), chips, sub: `${p?.mode ?? 'oneshot'}, ${mine.length} ${mine.length === 1 ? 'job' : 'jobs'}` };
}
// Runners offered by the filter: only the ones that still have rows here, alphabetical. An approved runner
// without rows has nothing to filter away, so it is never listed; a runner the workspace allow-list dropped
// but whose rows remain still is, so its rows stay reachable.
function runnerNames(rows) {
  return [...new Set(rows.map((r) => r.source))].sort();
}
const jobsOf = (rows, sel) => (sel ? rows.filter((r) => r.source === sel).length : rows.length);

// The pending of a forced round, both Check now seats (the toolbar's ↻ and the stale banner's Refresh):
// the button becomes the spinner alone, the same ↻ glyph turning (no words, the frame and the glyph
// size untouched), disabled and aria-busy until the action's POST answers. The server acks the click at
// once and runs the forced round on its own, so the spinner is a short blink whatever the round costs;
// the round's panel_status event lands when it ends. The guard is the workspace,
// not the button: the head rebuilds on every render, and a click while a round runs is a silent no-op.
// The label swap alone would shrink the word seat (the banner's Refresh) to a glyph square and jump
// the layout, so the flight freezes the seat at the label's width.
const checking = new Set();
const seatW = new Map(); // the frozen width of each seat (keyed by its label) while its round runs
function checkBtn(ctx, act, label) {
  const key = `${WS}:jobs`, busy = checking.has(key);
  const b = pnBtn(busy ? '↻' : label, () => {
    if (checking.has(key)) return;
    checking.add(key);
    seatW.set(label, b.getBoundingClientRect().width); // the idle build's word width, before the rerender
    ctx.rerender();
    act('refresh').finally(() => { checking.delete(key); seatW.delete(label); ctx.rerender(); }); // post() never rejects: it toasts on its own; the rerender looks the current record up (see body.js)
  }, 'Check now');
  if (busy) {
    b.replaceChildren(h('span', 'spinning', '↻'));
    const w = seatW.get(label);
    if (w) b.style.width = `${w}px`; // the busy build rides the frozen word seat, never a glyph square
    b.classList.add('busy');
    b.disabled = true;
    b.setAttribute('aria-busy', 'true');
  }
  return b;
}

export const jobs = {
  rank: 10,
  rowSel: 'li.jr',
  zoneRows: 8, // the auto height of the zone: 8 rows, else the content
  colsId: () => 'jobs', // one column state per workspace: the list is flat, the runner is a column
  keepRows: true, // render reuses the row list across redraws: a poll tick must not destroy a hovered row
  summary(data, status) {
    const rows = jobRows(data), n = (f) => rows.filter(f).length;
    const parts = [
      [n((r) => r.state === 'failed'), 'failed', 'crit'],
      [n((r) => r.state === 'waiting'), 'waiting', 'warn'],
      [n((r) => r.state === 'running' || r.state === 'queued'), 'running', 'ok'],
      [n((r) => r.pending), 'checking', 'n'],
      [n((r) => r.state === 'unknown' && !r.pending), 'unknown', 'n'],
      [n((r) => r.state === 'done' || r.state === 'stopped'), 'done', 'n'],
    ].filter(([c]) => c).map(([c, w, s]) => ({ n: c, word: w, sev: s }));
    if (parts.length) return parts;
    return [rows.length ? { n: rows.length, word: rows.length === 1 ? 'job' : 'jobs', sev: 'n' } : { n: 0, word: 'no jobs', sev: 'n' }];
  },
  meta: (data, status) => (hm(status?.at) ? `checked ${hm(status.at)}` : ''), // the last check time, shown while expanded
  collapsed: (data) => !jobRows(data).some((r) => !JOB_END.has(r.state) || r.state === 'failed'), // anything running, waiting or failed keeps it open
  stale(data, status) { const s = jobStale(data, status); return !!(s.bad.size || s.all || s.changed.size || s.marked.size); },
  buttons(data, status, act, ctx) {
    const rows = jobRows(data), names = runnerNames(rows), sel = names.includes(ctx.ui.runner) ? ctx.ui.runner : null, total = jobsOf(rows, sel);
    const label = sel ? `${runnerSrcLabel(sel)}, ${runnerSrcList.find((p) => p.name === sel)?.mode ?? 'oneshot'}` : 'All runners';
    const jfBtn = h('button', 'jf', `Runner: ${label}, ${total} ${total === 1 ? 'job' : 'jobs'}`);
    jfBtn.type = 'button'; jfBtn.dataset.fk = 'jf'; jfBtn.title = jfBtn.textContent;
    jfBtn.setAttribute('aria-haspopup', 'listbox');
    jfBtn.onclick = () => (jf.panel === ctx.panelId ? jfClose(true) : ((jf.panel = ctx.panelId), (jf.btn = jfBtn), jfBuild(null), jfBtn.setAttribute('aria-expanded', 'true')));
    return [
      !ctx.collapsed && ctx.ui.order?.length && pnBtn('Reset order', () => { hotRows.clear(); ctx.setUi({ order: undefined }); ctx.rerender(); }),
      names.length > 1 && jfBtn, // two or more occupied runners: fewer means no choice to make
      !ctx.collapsed && checkBtn(ctx, act, '↻'),
      !ctx.collapsed && rows.some((r) => JOB_END.has(r.state) && !r.source.startsWith('@')) && pnBtn('Clear done', () => act('clear')),
    ].filter(Boolean);
  },
  render(el, data, status, act, ctx) {
    const rows = jobRows(data), st = jobStale(data, status), cols = colsFor('jobs', data), dyn = cols.filter((c) => c.field);
    const names = runnerNames(rows), sel = names.includes(ctx.ui.runner) ? ctx.ui.runner : null;
    const keys = () => ordered.map(jobKey), ordered = jobOrder(rows, st, ctx.ui.order);
    // Lines above the list: a banner for the selected stale or failed runner, and the notes that belong to no single runner.
    const above = []; // rebuilt every render; only the row list below is reused
    const staleOf = (name) => (st.bad.has(name) ? `stale since ${hm(st.bad.get(name).at)}${st.bad.get(name).error ? `: ${st.bad.get(name).error}` : ''}` : st.marked.has(name) ? `stale: ${st.marked.get(name)}` : st.changed.has(name) ? 'stale: files changed, approve again' : '');
    if (sel && staleOf(sel)) {
      const b = h('div', 'jb warn', staleOf(sel));
      b.title = staleOf(sel);
      b.append(checkBtn(ctx, act, 'Refresh'));
      above.push(b);
    } else if (sel) {
      const nf = rows.filter((r) => r.source === sel && r.state === 'failed').length;
      if (nf) { const t = `${nf} ${nf === 1 ? 'job' : 'jobs'} failed`; above.push(Object.assign(h('div', 'jb crit', t), { title: t })); }
    }
    if (st.all) above.push(Object.assign(h('div', 'jb warn', `Check failed${status.error ? `: ${status.error}` : ''}`), { title: `Check failed${status.error ? `: ${status.error}` : ''}` }));
    if (!status && !replaying && rows.length) above.push(Object.assign(h('div', 'jb warn', 'Not checked since restart'), { title: 'Not checked since restart' }));
    const shown = sel ? ordered.filter((r) => r.source === sel) : ordered;
    // The list lives across renders (keepRows): a poll tick rebuilds the panel around it but reuses
    // every row whose data did not change, so a row the pointer rests on keeps its element and its
    // :hover (a browser that updates hover only on mouse moves, like Firefox, drops it on a rebuilt
    // row) and a press in progress is not pulled out from under the pointer. The cache on the list
    // holds the last drawn li per row key with the signature of the row data it was drawn from.
    const ul = el.querySelector(':scope > .pn-list') ?? h('ul', 'pn-list');
    const cache = ul._jr ?? (ul._jr = new Map());
    ul.querySelector(':scope > .ch')?.remove(); // the column header is prepended again below
    const clear = () => ul.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    // A drag that leaves a row for the column head, a banner or the section's own head is refused there:
    // dragenter and dragleave fire where dragover does not, and the bubble dragover runs after the row's own
    // handler (the tabs.js pattern), so a refused spot never keeps the last row's mark lit as a dead stripe.
    const zone = el.closest('.pn');
    if (zone && !zone._dg) {
      zone._dg = true;
      const off = () => zone.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      const refused = (ev) => { if (!(ev.target instanceof Element) || !ev.target.closest('li[draggable]')) off(); };
      zone.addEventListener('dragenter', refused);
      zone.addEventListener('dragleave', refused);
      zone.addEventListener('dragover', (ev) => { if (!ev.defaultPrevented) off(); });
    }
    const stale = (r) => st.bad.has(r.source) || st.changed.has(r.source) || st.marked.has(r.source) || st.all;
    const bind = (li, r, key) => { // the drag and remove handlers rebind every render: their closures hold this render's ctx and order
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
      const xb = li.querySelector('.xb');
      if (xb) xb.onclick = () => act('unwatch', { ids: [r.id], source: r.source });
    };
    const lis = shown.map((r) => {
      const key = jobKey(r), manual = !!ctx.ui.order?.length, sn = (jobChangeTime(r), rowSeen.get(key));
      if (sn.turned) { sn.turned = false; if (manual && r.state === 'failed' && sn.fresh) hotRows.add(`${key}@${sn.t}`); } // only a live turn to failed, not an old failure seen after a reload
      const hot = manual && r.state === 'failed' && hotRows.has(`${key}@${sn.t}`);
      const sig = JSON.stringify([r, stale(r), hot, dyn.map((c) => c.key)]); // the field columns too: a row cached before a key first showed up must rebuild to gain its cell
      let c = cache.get(key);
      if (!c || c.sig !== sig) {
        const li = jobRow(r, { key, act, stale: stale(r), hot, cols: dyn });
        cache.set(key, c = { li, sig });
        if (!sn.shown) { sn.shown = true; if (!replaying && sn.fresh) li.classList.add('new'); }
      } else {
        c.li.classList.remove('new'); // the one-render highlights of the first draw must not stick to a reused row
        if (c.li.classList.contains('chg') && !(sn.fresh && Date.now() - jobChangeTime(r) < 1500)) c.li.classList.remove('chg');
      }
      bind(c.li, r, key);
      return c.li;
    });
    let at = ul.firstChild; // place the rows in order, touching only what moved
    for (const li of lis) { if (li === at) at = at.nextSibling; else ul.insertBefore(li, at); }
    while (at) { const n = at.nextSibling; at.remove(); at = n; } // rows this render does not show (a filtered-out row stays in the cache)
    for (const k of cache.keys()) if (!ordered.some((r) => jobKey(r) === k)) cache.delete(k); // a row the workspace lost
    for (const c of [...el.children]) if (c !== ul) c.remove(); // the banners rebuild, the list stays attached
    if (shown.length) {
      if (ul.parentElement !== el) el.append(ul);
      ul.before(...above);
      tickDurAll(ul); // one tier for every running row of the list
    } else {
      ul.remove();
      el.append(...above, h('div', 'pn-empty', sel ? `No jobs from ${runnerSrcLabel(sel)} yet.` : 'No jobs yet.'));
    }
    // C4: the column defaults (an empty column hides) and the "N hidden" badge count every row of every runner of the
    // workspace, whatever the filter shows. While a filter is active the hidden rows live in a detached list the column
    // code measures against; the shown ones are already in the DOM, and a hidden column's cells stay in it either way.
    ctx.measure = sel
      ? h('ul', 'pn-list', ...ordered.map((r) => jobRow(r, { key: jobKey(r), act, stale: stale(r), hot: false, cols: dyn })))
      : el;
    jfSync(ctx, [{ name: null, label: 'All runners', chips: [], sub: `${rows.length} ${rows.length === 1 ? 'job' : 'jobs'}` }, ...names.map((n) => jfItem(n, rows, st, status))], sel, el.closest('.pn')?.querySelector('.jf') ?? null);
    colHead(el, ctx, cols);
  },
};
