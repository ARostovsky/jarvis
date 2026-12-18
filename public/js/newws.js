import { postJson } from './api.js';
import { openArchived } from './archived.js';
import { openDlg } from './dlgkit.js';
import { ceilShow, ceilText } from './ceiling.js';
import { loadConnections } from './connections.js';
import { ceilingDefault } from './state.js';
import { ui } from './ui.js';
import { $ } from './util/dom.js';
import { toast } from './util/toast.js';

// New workspace dialog: themed dropdowns. Folder fields are editable comboboxes over the recent lists, model and effort are
// selects; the real <select> stays hidden as the value holder, so the form code reads .value as before.
const shortPath = (p, max = 34) => { // keep head and tail, ellipsis in the middle: /home/…/last/segments
  if (p.length <= max) return p;
  const segs = p.split('/'), n = p.startsWith('/') ? 2 : 1, head = segs.slice(0, n).join('/');
  let tail = segs.pop();
  while (segs.length > n && (head + '/…/' + segs[segs.length - 1] + '/' + tail).length <= max) tail = segs.pop() + '/' + tail;
  return segs.length > n ? head + '/…/' + tail : head + '/…/' + tail;
};
function dropdown(root, { items, pick, current, editable = false }) { // items(): [{value, label?}]; pick(value); current(): selected value
  const ul = root.querySelector('ul'), ctl = root.querySelector(editable ? 'input' : '.ddb');
  let shown = [], act = -1;
  ctl.setAttribute('role', 'combobox'); ctl.setAttribute('aria-haspopup', 'listbox'); ctl.setAttribute('aria-expanded', 'false'); ul.setAttribute('role', 'listbox');
  ul.id ||= ctl.id + '-list'; ctl.setAttribute('aria-controls', ul.id);
  if (editable) ctl.setAttribute('aria-autocomplete', 'list');
  const close = () => { ul.hidden = true; ctl.setAttribute('aria-expanded', 'false'); ctl.removeAttribute('aria-activedescendant'); };
  const mark = (i) => {
    act = i;
    [...ul.children].forEach((li, j) => li.classList.toggle('on', j === i));
    const li = ul.children[i];
    if (li) { ctl.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); } else ctl.removeAttribute('aria-activedescendant');
  };
  const open = (filter = '') => {
    const f = filter.toLowerCase(), cur = current();
    shown = items().filter((it) => !f || it.value.toLowerCase().includes(f));
    if (editable && shown.length === 1 && shown[0].value === filter) shown = []; // the typed value is already the only match
    ul.replaceChildren(...shown.map((it, i) => {
      const li = document.createElement('li');
      li.id = `${ul.id}-${i}`; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(it.value === cur));
      li.textContent = it.label ?? shortPath(it.value); li.title = it.value;
      li.onmousedown = (e) => { e.preventDefault(); choose(i); };
      li.onmousemove = () => act !== i && mark(i);
      return li;
    }));
    if (!shown.length) return close();
    ul.hidden = false; ctl.setAttribute('aria-expanded', 'true');
    const sel = shown.findIndex((it) => it.value === cur);
    mark(editable ? -1 : Math.max(sel, 0));
  };
  const choose = (i) => { if (shown[i]) pick(shown[i].value); close(); };
  const move = (d) => { if (ul.hidden) return open(); mark((act + d + shown.length) % shown.length); };
  ctl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Escape' && !ul.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Enter' && !ul.hidden && act >= 0) { e.preventDefault(); choose(act); }
    else if (!editable && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); ul.hidden ? open() : choose(act); }
    else if (!editable && e.key.length === 1 && !e.ctrlKey && !e.metaKey) { // type-ahead: jump to the next entry starting with the letter
      if (ul.hidden) open();
      const k = e.key.toLowerCase(), at = shown.findIndex((it, i) => i > act && (it.label ?? it.value).toLowerCase().startsWith(k));
      mark(at >= 0 ? at : shown.findIndex((it) => (it.label ?? it.value).toLowerCase().startsWith(k)));
    } else if (e.key === 'Tab') close();
  });
  ctl.addEventListener('blur', close);
  if (editable) {
    ctl.addEventListener('input', () => open(ctl.value));
    root.querySelector('.chev').addEventListener('mousedown', (e) => { e.preventDefault(); ctl.focus(); ul.hidden ? open() : close(); });
  } else ctl.addEventListener('mousedown', (e) => { e.preventDefault(); ctl.focus(); ul.hidden ? open() : close(); });
  return { close };
}
const syncShort = (input) => { // blurred long path: show head and tail instead of a cut-off start
  const box = input.closest('.cb'), v = input.value, s = shortPath(v, 40);
  box.querySelector('.short').textContent = s; box.classList.toggle('shortened', s !== v); input.title = v;
};
for (const [id, list] of [['wsProject', 'recentProject'], ['wsNotes', 'recentNotes']]) {
  const input = $(id);
  dropdown(input.closest('.cb'), { editable: true, items: () => [...$(list).children].map((o) => ({ value: o.value })), current: () => input.value, pick: (v) => { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); } });
  input.addEventListener('input', () => syncShort(input));
}
for (const id of ['wsModel', 'wsEffort', 'wsConn']) {
  const sel = $(id), btn = $(id + 'Btn'), paint = () => { btn.textContent = sel.selectedOptions[0].textContent; };
  dropdown(btn.closest('.dd'), { items: () => [...sel.options].map((o) => ({ value: o.value, label: o.textContent })), current: () => sel.value, pick: (v) => { sel.value = v; paint(); } });
  btn.setAttribute('aria-labelledby', `${btn.parentElement.parentElement.querySelector('label').id ||= id + 'Lbl'} ${id}Btn`);
  paint();
}
const hintNotes = () => { $('notesHint').hidden = !prefilled || $('wsNotes').value !== prefilled; };
const syncNewWs = () => { syncShort($('wsProject')); syncShort($('wsNotes')); hintNotes(); };
$('wsNotes').addEventListener('input', hintNotes);

// Recent folders, newest first. No prefill of the datalists: the browser filters a datalist by the typed text, so a filled input would hide the rest.
let prefilled = ''; // the value we filled in, so a manual edit is never overwritten
export async function openNewWs() {
  try {
    const recent = await (await fetch('/recent')).json();
    for (const [id, k] of [['recentProject', 'project'], ['recentNotes', 'notes']]) $(id).replaceChildren(...recent[k].map((p) => Object.assign(document.createElement('option'), { value: p })));
    prefilled = '';
  } catch {}
  await loadConnections(); // local and quick: the dropdown is complete before the dialog opens, so a pick cannot be reset under the user
  syncNewWs();
  $('wsCeil').placeholder = `default (${ceilingDefault > 0 ? ceilingDefault : 'none'})`;
  ceilShow($('wsCeil'), $('wsCeilErr'));
  openDlg($('newws'));
}

let prefillSeq = 0; // the server normalizes the typed path; only the newest answer counts
$('wsProject').addEventListener('input', async () => {
  const q = $('wsProject').value.trim(), seq = ++prefillSeq;
  let n = '';
  if (q) try { n = (await (await fetch(`/recent?project=${encodeURIComponent(q)}`)).json()).projectNote ?? ''; } catch {}
  if (seq !== prefillSeq) return;
  const cur = $('wsNotes').value;
  if (cur === prefilled || !cur) { $('wsNotes').value = prefilled = n; syncShort($('wsNotes')); } // no history clears an auto-prefill, a typed value stays
  hintNotes();
});
$('emptyNew').onclick = openNewWs;
$('emptyArchive').onclick = openArchived;
$('newwsForm').onsubmit = async (ev) => {
  if (ev.submitter?.value !== 'ok') return;
  const c = ceilText($('wsCeil').value);
  if (c.err) { ev.preventDefault(); ceilShow($('wsCeil'), $('wsCeilErr'), c.err); return $('wsCeil').focus(); }
  const r = await postJson('/workspaces', { ceiling: c.v, name: $('wsName').value.trim(), project: $('wsProject').value.trim(), notes: $('wsNotes').value.trim(), model: $('wsModel').value, effort: $('wsEffort').value, connectionId: $('wsConn').value });
  if (!r.ok) return toast(`create failed: ${await r.text()}`);
  $('wsName').value = $('wsProject').value = $('wsNotes').value = $('wsCeil').value = ''; prefilled = ''; syncNewWs();
  ui.switchTo((await r.json()).id);
};
