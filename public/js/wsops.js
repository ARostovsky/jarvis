import { postJson, wsPost } from './api.js';
import { dropDrafts } from './drafts.js';
import { setWS, WS } from './state.js';
import { ui } from './ui.js';
import { choose } from './util/choose.js';
import { $ } from './util/dom.js';
import { noteTimer, toast } from './util/toast.js';

// One op of each kind at a time: the callers are menu items and double clicks, no button stays on
// screen to disable, so an in-flight flag is the honest-pending guard here.
const inFlight = new Set();
const one = (key, fn) => async (...a) => {
  if (inFlight.has(key)) return;
  inFlight.add(key);
  try { return await fn(...a); } finally { inFlight.delete(key); }
};

export const renameWs = one('rename', async (w) => {
  const name = prompt('Rename workspace', w.name)?.trim();
  if (name && name !== w.name) {
    const r = await wsPost('/api/workspaces/rename', { ws: w.id, name });
    if (!r.ok) toast(`rename failed: ${r.text}`);
  }
  ui.refreshTabs();
});

export const notesWs = one('notes', async (w) => {
  const notes = prompt('Notes folder (empty clears)', w.notes ?? '');
  if (notes !== null && notes.trim() !== (w.notes ?? '')) {
    const r = await wsPost('/api/workspaces/notes', { ws: w.id, notes: notes.trim() });
    if (!r.ok) toast(`notes failed: ${r.text}`);
  }
  ui.refreshTabs();
});

export const stopAllWs = one('stopall', async (id) => {
  const r = await wsPost('/api/stopall', { ws: id });
  if (!r.ok) toast(`stop failed: ${r.text}`);
  ui.refreshTabs();
}); // an open menu takes the Esc: it does not also close the agent panel


export const archiving = new Set(); // workspace ids with an archive in flight: a second click must not start another
export async function archiveWs(w) {
  if (archiving.has(w.id)) return; // the menu item is disabled too; note() would hide the "Archiving…" status after 2.5 s
  archiving.add(w.id);
  const status = $('note');
  try {
    const pr = await wsPost('/api/workspaces/archive/preview', { ws: w.id }).catch((e) => /** @type {any} */ ({ ok: false, text: e.message }));
    if (!pr.ok && /^no workspace/.test(pr.text)) return; // already archived elsewhere: the finally refreshes the tabs
    if (!pr.ok) return toast(`archive preview failed: ${pr.text || pr.status}`);
    const pv = pr.json;
    const left = pv && (pv.open || pv.parked) ? ` Its ${pv.open} open and ${pv.parked} parked items stay in its notes folder under workspaces/_archive/ (restore to bring them back).` : '';
    const v = await choose(`ARCHIVE "${w.name}"?`, '',
      'Agents are stopped and the workspace moves to the archive. Branches already merged into main (or empty) and their clean worktrees are removed; committed work stays on the other jarvis/<id> branches, plain workdirs, files ignored by git (.env, node_modules) and logs move with it, and you can restore it any time.' + left,
      [{ value: 'archive', label: 'ARCHIVE' }]);
    if (!v) return;
    // Stays up until the archive ends (note() would hide it after 2.5 s).
    clearTimeout(noteTimer); // a note() timer must not hide it early
    status.textContent = `Archiving ${w.name}…`;
    status.classList.add('show');
    const send = (data) => wsPost('/api/workspaces/archive', data).catch((e) => /** @type {any} */ ({ ok: false, status: 0, text: e.message }));
    const busy = (r) => r.status === 409 && /^archive in progress/.test(r.text);
    let r = await send({ ws: w.id });
    if (r.status === 409 && !busy(r)) {
      status.classList.remove('show');
      const c = await choose('UNCOMMITTED CHANGES', r.text, "Commit them to each agent's own branch, then archive? To throw changes away instead, delete those agents one by one first.",
        [{ value: 'commit', label: 'COMMIT ALL & ARCHIVE' }]);
      if (!c) return;
      clearTimeout(noteTimer);
      status.textContent = `Archiving ${w.name}…`;
      status.classList.add('show');
      r = await send({ ws: w.id, commit: true });
    }
    if (!r.ok && /^no workspace/.test(r.text)) return; // already archived: nothing to report
    if (!r.ok) return toast(`archive failed: ${r.text || r.status}`);
    dropDrafts(w.id);
    if (WS === w.id) setWS(null);
    const n = r.json?.notes;
    if (n?.result === 'collision' || n?.result === 'error') toast(`archived, but the notes folder of ${w.id} was not moved: ${n.error ?? 'workspaces/_archive/' + w.id + ' already exists'}`);
    if (r.json?.kept?.length) toast(`kept, not safe to remove:\n${r.json.kept.join('\n')}`);
  } finally {
    archiving.delete(w.id);
    if (!archiving.size && status.textContent.startsWith('Archiving ')) status.classList.remove('show'); // not a later note()
    ui.refreshTabs();
  }
}

export async function deleteArchivedUi(a) {
  const r = await postJson('/api/workspaces/archived/info', { id: a.id });
  if (!r.ok) return toast(`delete failed: ${await r.text()}`);
  const info = await r.json();
  const lines = [
    `Deleted for good: the event log (graph, chats, board) of ${info.agents} agent(s) and Jarvis.`,
    info.parked.length ? `Deleted for good: plain workdirs ${info.parked.join(', ')}.` : 'No plain workdirs to delete.',
    info.ignored.length ? `Deleted for good: files ignored by git, parked from agent workdirs:\n  ${info.ignored.join('\n  ')}` : 'No parked ignored files to delete.',
    info.branches.length ? `Kept: agent branches in your repos:\n  ${info.branches.join('\n  ')}` : 'No agent branches.',
  ].join('\n\n');
  $('archived').close();
  const v = await choose(`DELETE "${info.name}" PERMANENTLY?`, lines, 'This cannot be undone.', [{ value: 'delete', label: 'DELETE FOREVER', danger: true }]);
  if (!v) return;
  const name = prompt(`Type the workspace name to confirm: ${info.name}`);
  if (name === null) return;
  const d = await wsPost('/api/workspaces/archived/delete', { id: a.id, name });
  if (!d.ok) return toast(`delete failed: ${d.text}`);
  dropDrafts(a.id);
  ui.refreshTabs();
}
