import { h } from './util/dom.js';

// The shared code viewer: one tab per file, line numbers in their own column, the text set with
// textContent (never innerHTML). files = [{ path, text, truncated, binary }], the shape of
// GET /api/runner-sources/files and /api/metric-collectors/files; manifest.json is one of the tabs,
// its text is shown as returned (the server pretty-prints it).
export function codeView(files, { warn = '' } = {}) {
  const box = h('div', 'code'), list = (Array.isArray(files) ? files : []).filter((f) => f && f.path != null);
  if (!list.length) {
    box.append(h('div', 'code-empty', 'No files.'));
    return box;
  }
  const tabs = h('div', 'code-tabs'), pre = h('pre', 'code-pre'), trunc = h('div', 'code-trunc', 'Shown up to 400 lines');
  const text = (f) => (f.binary ? '(binary file, not shown)' : String(f.text ?? ''));
  const show = (f) => {
    for (const b of tabs.querySelectorAll('.code-tab')) b.setAttribute('aria-selected', String(b.dataset.path === f.path));
    const lines = text(f).replace(/\n$/, '').split('\n');
    pre.replaceChildren(h('div', 'code-nums', ...lines.map((_, i) => h('span', '', String(i + 1)))), h('code', 'code-text', text(f)));
    trunc.hidden = !f.truncated;
  };
  list.forEach((f, i) => {
    const b = h('button', 'code-tab', f.path);
    b.type = 'button';
    b.dataset.path = f.path;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(i === 0));
    b.title = f.path;
    b.onclick = () => show(f);
    tabs.append(b);
  });
  if (warn) tabs.append(h('em', 'code-warn', warn));
  trunc.hidden = true;
  show(list[0]);
  box.append(tabs, pre, trunc);
  return box;
}
