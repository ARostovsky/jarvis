import { colHead, COLS } from './columns.js';
import { hm, JOB_END, jobChangeTime, jobKey, jobOrder, jobRow, jobRows, runnerSrcLabel, jobStale, pnBtn, pdrag, setPdrag, tickDurAll } from './jobrows.js';
import { hotRows, runnerSrcList, replaying, rowSeen, WS, wsRunnerSources } from '../state.js';
import { h } from '../util/dom.js';

// The runner filter of the Jobs header: one popover for the whole page, opened by the section's
// `button.jf`. Every render stores the current items; while it is open the popover follows its
// button through redraws and rebuilds its list only when what it shows changed.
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
// Runners offered by the filter: the ones enabled in this workspace plus any runner that still has rows here, alphabetical.
function runnerNames(rows) {
  const allow = wsRunnerSources.get(WS);
  const enabled = runnerSrcList.filter((p) => (p.status === 'approved' || p.status === 'changed') && (!allow?.length || allow.includes(p.name))).map((p) => p.name);
  return [...new Set([...enabled, ...rows.map((r) => r.source)])].sort();
}
const jobsOf = (rows, sel) => (sel ? rows.filter((r) => r.source === sel).length : rows.length);

export const jobs = {
  rank: 10,
  rowSel: 'li.jr',
  zoneRows: 8, // the auto height of the zone: 8 rows, else the content
  colsId: () => 'jobs', // one column state per workspace: the list is flat, the runner is a column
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
      jfBtn,
      !ctx.collapsed && pnBtn('↻', () => act('refresh'), 'Check now'),
      !ctx.collapsed && rows.some((r) => JOB_END.has(r.state) && !r.source.startsWith('@')) && pnBtn('Clear done', () => act('clear')),
    ].filter(Boolean);
  },
  render(el, data, status, act, ctx) {
    const rows = jobRows(data), st = jobStale(data, status);
    const names = runnerNames(rows), sel = names.includes(ctx.ui.runner) ? ctx.ui.runner : null;
    const keys = () => ordered.map(jobKey), ordered = jobOrder(rows, st, ctx.ui.order);
    // Lines above the list: a banner for the selected stale or failed runner, and the notes that belong to no single runner.
    const staleOf = (name) => (st.bad.has(name) ? `stale since ${hm(st.bad.get(name).at)}${st.bad.get(name).error ? `: ${st.bad.get(name).error}` : ''}` : st.marked.has(name) ? `stale: ${st.marked.get(name)}` : st.changed.has(name) ? 'stale: files changed, approve again' : '');
    if (sel && staleOf(sel)) {
      const b = h('div', 'jb warn', staleOf(sel));
      b.title = staleOf(sel);
      b.append(pnBtn('Refresh', () => act('refresh'), 'Check now'));
      el.append(b);
    } else if (sel) {
      const nf = rows.filter((r) => r.source === sel && r.state === 'failed').length;
      if (nf) { const t = `${nf} ${nf === 1 ? 'job' : 'jobs'} failed`; el.append(Object.assign(h('div', 'jb crit', t), { title: t })); }
    }
    if (st.all) el.append(Object.assign(h('div', 'jb warn', `Check failed${status.error ? `: ${status.error}` : ''}`), { title: `Check failed${status.error ? `: ${status.error}` : ''}` }));
    if (!status && !replaying && rows.length) el.append(Object.assign(h('div', 'jb warn', 'Not checked since restart'), { title: 'Not checked since restart' }));
    const shown = sel ? ordered.filter((r) => r.source === sel) : ordered;
    const ul = h('ul', 'pn-list');
    const clear = () => ul.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    const stale = (r) => st.bad.has(r.source) || st.changed.has(r.source) || st.marked.has(r.source) || st.all;
    for (const r of shown) {
      const key = jobKey(r), manual = !!ctx.ui.order?.length, sn = (jobChangeTime(r), rowSeen.get(key));
      if (sn.turned) { sn.turned = false; if (manual && r.state === 'failed' && sn.fresh) hotRows.add(`${key}@${sn.t}`); } // only a live turn to failed, not an old failure seen after a reload
      const li = jobRow(r, { key, act, stale: stale(r), hot: manual && r.state === 'failed' && hotRows.has(`${key}@${sn.t}`) });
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
    if (shown.length) { tickDurAll(ul); el.append(ul); } // one tier for every running row of the list
    else el.append(h('div', 'pn-empty', sel ? `No jobs from ${runnerSrcLabel(sel)} yet.` : 'No jobs yet.'));
    // C4: the column defaults (an empty column hides) and the "N hidden" badge count every row of every runner of the
    // workspace, whatever the filter shows. While a filter is active the hidden rows live in a detached list the column
    // code measures against; the shown ones are already in the DOM, and a hidden column's cells stay in it either way.
    ctx.measure = sel
      ? h('ul', 'pn-list', ...ordered.map((r) => jobRow(r, { key: jobKey(r), act, stale: stale(r), hot: false })))
      : el;
    jfSync(ctx, [{ name: null, label: 'All runners', chips: [], sub: `${rows.length} ${rows.length === 1 ? 'job' : 'jobs'}` }, ...names.map((n) => jfItem(n, rows, st, status))], sel, el.closest('.pn')?.querySelector('.jf') ?? null);
    colHead(el, ctx, COLS.jobs);
  },
};
