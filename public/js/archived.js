import { wsPost } from './api.js';
import { openDlg } from './dlgkit.js';
import { ui } from './ui.js';
import { $ } from './util/dom.js';
import { toast } from './util/toast.js';
import { deleteArchivedUi } from './wsops.js';

export let archivedSig = '', archivedData = [];
const archExpanded = new Set(); // project paths of the open groups; in memory only
const projName = (p) => (p ? p.split('/').filter(Boolean).pop() ?? p : 'no project folder');
export function renderArchived(archived) {
  const sig = JSON.stringify(archived);
  if (sig === archivedSig) return; // the 2 s poll must not rebuild the rows: replaceChildren resets the scroll of the open list
  archivedSig = sig;
  archivedData = archived;
  drawArchived();
}
function drawArchived() {
  const list = $('archivedList'), q = $('archSearch').value.trim().toLowerCase(), top = list.scrollTop;
  $('archived').classList.toggle('searching', !!q);
  const groups = new Map();
  for (const a of archivedData) {
    const name = projName(a.project);
    if (q && !a.name.toLowerCase().includes(q) && !name.toLowerCase().includes(q)) continue;
    if (!groups.has(a.project ?? '')) groups.set(a.project ?? '', []);
    groups.get(a.project ?? '').push(a);
  }
  const newest = (items) => items.reduce((m, a) => (a.archivedAt > m ? a.archivedAt : m), '');
  const nodes = [...groups].sort((x, y) => newest(y[1]).localeCompare(newest(x[1])) || projName(x[0]).localeCompare(projName(y[0])) || x[0].localeCompare(y[0])).map(([path, items]) => {
    const open = !!q || archExpanded.has(path), name = projName(path);
    const head = Object.assign(document.createElement('button'), { type: 'button', className: 'agh', title: path || name });
    head.setAttribute('aria-expanded', String(open));
    if (q) head.setAttribute('aria-disabled', 'true'); // a search shows every match open, so the header does not toggle
    head.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    head.append(Object.assign(document.createElement('span'), { className: 'agn', textContent: name }), Object.assign(document.createElement('span'), { className: 'agc', textContent: items.length }));
    const body = Object.assign(document.createElement('div'), { className: 'agb', hidden: !open });
    head.onclick = () => {
      if ($('archSearch').value.trim()) return; // a search shows every match open
      const now = !archExpanded.has(path);
      now ? archExpanded.add(path) : archExpanded.delete(path);
      head.setAttribute('aria-expanded', String(now)); body.hidden = !now;
    };
    body.append(...items.sort((x, y) => y.archivedAt.localeCompare(x.archivedAt)).map((a) => {
      const row = Object.assign(document.createElement('div'), { className: 'ari' });
      const when = new Date(a.archivedAt).toLocaleString();
      const label = Object.assign(document.createElement('span'), { className: 'arn', textContent: a.name, title: a.name });
      const date = Object.assign(document.createElement('span'), { className: 'ard', textContent: when, title: `archived ${when}` });
      const btn = Object.assign(document.createElement('button'), { textContent: 'RESTORE', style: 'border:1px solid var(--line);padding:6px 12px', onclick: async () => {
        const r = await wsPost('/api/workspaces/restore', { id: a.id });
        if (!r.ok) return toast(`restore failed: ${r.text}`);
        $('archived').close();
        ui.switchTo(a.id);
      } });
      const del = Object.assign(document.createElement('button'), { textContent: 'DELETE', className: 'danger', style: 'border:1px solid var(--line);padding:6px 12px', onclick: () => deleteArchivedUi(a) });
      row.append(label, date, btn, del);
      return row;
    }));
    const g = Object.assign(document.createElement('div'), { className: 'ag' });
    g.append(head, body);
    return g;
  });
  if (!nodes.length && q) nodes.push(Object.assign(document.createElement('div'), { className: 'are', textContent: `No archived workspace matches "${$('archSearch').value.trim()}".` }));
  list.replaceChildren(...nodes);
  list.scrollTop = top;
}
$('archSearch').oninput = drawArchived;
export function openArchived() { // a query from the last visit must not hide rows
  $('archSearch').value = '';
  drawArchived();
  openDlg($('archived'));
}
