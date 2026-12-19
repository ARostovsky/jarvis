import { h } from './util/dom.js';

// The shared code viewer: one tab per file, line numbers in their own column, the text set with
// textContent (never innerHTML). files = [{ path, text, truncated, totalLines, binary }], the shape of
// GET /api/runner-sources/files and /api/metric-collectors/files; manifest.json is one of the tabs,
// its text is shown as returned (the server pretty-prints it).
// `dim` (the read-only manifest view of the Metric collectors dialog) mutes every "key": token of the
// pretty-printed JSON; the code lives in a .coll-body.code-host, which sizes it to the pane so the
// viewer is the only scroller (no nested double scroll).
// `wrap` (the Metric collectors dialog) adds the Wrap toggle with that starting state: on, long lines
// fold; off, they scroll sideways (the Runners dialog passes nothing and keeps its wide-line scroller).
// `seen` (a Set of paths) + `onSeen` put a green viewed dot on every opened file tab; `sel` + `onSel`
// keep the open tab across the caller's rebuilds.
export function codeView(files, { warn = '', dim = false, wrap = undefined, onWrap = null, seen = null, onSeen = null, sel = null, onSel = null } = {}) {
  const box = h('div', `code${wrap ? ' wrap' : ''}`);
  const list = (Array.isArray(files) ? files : []).filter((f) => f && f.path != null);
  if (!list.length) {
    box.append(h('div', 'code-empty', 'No files.'));
    return box;
  }
  const tabs = h('div', 'code-tabs'), pre = h('pre', 'code-pre'), trunc = h('div', 'code-trunc');
  const text = (f) => (f.binary ? '(binary file, not shown)' : String(f.text ?? ''));
  const dimLine = (line) => {
    const m = line.match(/^(\s*)"([^"]+)"(\s*:)(.*)$/);
    if (!m) return line;
    const frag = document.createDocumentFragment();
    frag.append(m[1], h('span', 'code-key', `"${m[2]}"`), m[3], m[4]);
    return frag;
  };
  const shownLines = (f) => text(f).replace(/\n$/, '').split('\n');
  const show = (f) => {
    for (const b of tabs.querySelectorAll('.code-tab')) b.setAttribute('aria-selected', String(b.dataset.path === f.path));
    const lines = shownLines(f);
    const code = h('code', 'code-text');
    lines.forEach((l, i) => code.append(dim ? dimLine(l) : l, i < lines.length - 1 ? '\n' : ''));
    pre.replaceChildren(h('div', 'code-nums', ...lines.map((_, i) => h('span', '', String(i + 1)))), code);
    // the amber totals notice of a truncated file (Q4): the server caps at 400 lines and says the real count
    const cut = f.truncated && typeof f.totalLines === 'number' && f.totalLines > lines.length;
    trunc.textContent = cut
      ? `Showing ${lines.length} of ${f.totalLines} lines. The last ${f.totalLines - lines.length} lines of this file are not shown.`
      : 'Shown up to 400 lines'; // an old payload without totalLines keeps the quiet notice
    trunc.hidden = !f.truncated;
    onSel?.(f.path);
    if (seen && !seen.has(f.path)) {
      seen.add(f.path);
      tabs.querySelector(`.code-tab[data-path="${CSS.escape(f.path)}"]`)?.classList.add('seen');
      onSeen?.(f.path);
    }
  };
  list.forEach((f, i) => {
    const b = h('button', `code-tab${seen?.has(f.path) ? ' seen' : ''}`, f.path);
    b.type = 'button';
    b.dataset.path = f.path;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', 'false');
    b.title = f.path;
    b.onclick = () => show(f);
    tabs.append(b);
  });
  if (warn) tabs.append(h('em', 'code-warn', warn));
  if (wrap !== undefined) {
    // the Wrap toggle: on by default, long lines fold instead of being cut; the state stays on rebuilds
    const wt = h('button', 'btn sm quiet code-wrap', 'Wrap');
    wt.type = 'button';
    wt.setAttribute('aria-pressed', String(wrap));
    wt.title = 'On: long lines fold. Off: the code scrolls sideways.';
    wt.onclick = () => {
      const next = wt.getAttribute('aria-pressed') !== 'true';
      wt.setAttribute('aria-pressed', String(next));
      box.classList.toggle('wrap', next);
      onWrap?.(next);
    };
    tabs.append(wt);
  }
  trunc.hidden = true;
  show(sel != null && list.some((f) => f.path === sel) ? list.find((f) => f.path === sel) : list[0]);
  box.append(tabs, pre, trunc);
  return box;
}
