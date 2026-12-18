import { postJson, wsPost } from './api.js';
import { openDlg } from './dlgkit.js';
import { connList, setConnList, WS, wsConn, wsNames } from './state.js';
import { ui } from './ui.js';
import { choose } from './util/choose.js';
import { $, h } from './util/dom.js';
import { note, toast } from './util/toast.js';

// ---- connections: how agents reach an LLM (gateway or Anthropic login) ----
const connLabel = (id) => (connList.connections.find((c) => c.id === id) ?? connList.connections.find((c) => c.id === connList.default))?.name ?? 'Anthropic login';
export function renderVia() {
  $('via').hidden = !WS;
  $('via').textContent = WS ? `via ${connLabel(wsConn.get(WS))}` : '';
}
$('via').onclick = () => WS && connectionWs(WS);
$('via').onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); $('via').click(); } };
export async function loadConnections() {
  try { setConnList(await (await fetch('/connections', { cache: 'no-store' })).json()); } catch {}
  const sel = $('wsConn'), d = connList.connections.find((c) => c.id === connList.default), keep = sel.value;
  sel.replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: d ? `Default: ${d.name}` : 'Anthropic login (default)' }), ...connList.connections.map((c) => Object.assign(document.createElement('option'), { value: c.id, textContent: c.name })));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep; // a rebuild must not reset the user's pick
  $('wsConnBtn').textContent = sel.selectedOptions[0].textContent;
  if (cfEditing) $('cfDefault').disabled = !!connList.connections.find((c) => c.id === cfEditing)?.isDefault;
  renderVia();
  if ($('connections').open) renderConnections();
}
let cfEditing = null; // connection id being edited, '' = a new one, null = form closed
const cfResult = (text, cls = '') => { $('connResult').textContent = text; $('connResult').className = cls; };
// An error shows in the form; when the form is hidden (the Anthropic login row) nobody sees it there, so it is a toast.
const cfFail = (text) => { cfResult(text, 'bad'); if ($('connForm').hidden) toast(text); };
function renderConnections() {
  const btn = (label, onclick) => Object.assign(h('button', '', label), { type: 'button', onclick });
  const tag = () => h('span', 'pbadge active', 'DEFAULT'); // one right-aligned group per row: the tag or SET AS DEFAULT, then EDIT
  const rows = [h('div', '', h('span', 'cn', 'Anthropic login', h('small', '', 'built-in: the Claude login of this computer')), h('span', 'ract', connList.default === null ? tag() : btn('SET AS DEFAULT', () => setDefault(''))))];
  for (const c of connList.connections) {
    rows.push(h('div', '', h('span', 'cn', c.name, h('small', '', c.baseUrl)), h('span', 'ract', c.isDefault ? tag() : btn('SET AS DEFAULT', () => setDefault(c.id)), btn('EDIT', () => editConnection(c)))));
  }
  $('connList').replaceChildren(...rows);
}
function editConnection(c, focus = true) {
  cfEditing = c ? c.id : '';
  $('connForm').hidden = false;
  $('cfName').value = c?.name ?? ''; $('cfUrl').value = c?.baseUrl ?? ''; $('cfKey').value = '';
  $('cfKey').placeholder = c?.hasKey ? 'stored, leave empty to keep' : '';
  $('cfKey').required = !c?.hasKey;
  // a NEW connection starts with the suggested ids as real values (selected on focus); an edit shows exactly what is stored
  for (const [id, k] of [['cfHaiku', 'modelHaiku'], ['cfSonnet', 'modelSonnet'], ['cfOpus', 'modelOpus']]) $(id).value = c ? c[k] ?? '' : $(id).placeholder;
  $('cfDefault').hidden = $('cfDelete').hidden = !c; $('cfDefault').disabled = !!c?.isDefault;
  cfResult('');
  if (focus) $('cfName').focus();
}
document.querySelectorAll('#connForm .models input').forEach((i) => i.addEventListener('focus', () => i.select()));
function closeConnForm() { cfEditing = null; $('connForm').hidden = true; $('cfKey').value = ''; cfResult(''); }
async function connCall(path, data, reload = true) {
  const r = await postJson(path, data).catch((e) => e);
  if (r instanceof Error) { cfFail(`${path.slice(1)} failed: ${r.message}`); return null; }
  const text = await r.text();
  if (!r.ok) { cfFail(text || `failed (${r.status})`); return null; }
  if (reload) { await loadConnections(); ui.refreshTabs(); }
  return text ? JSON.parse(text) : {};
}
const cfBody = () => ({ name: $('cfName').value, baseUrl: $('cfUrl').value, apiKey: $('cfKey').value, modelHaiku: $('cfHaiku').value, modelSonnet: $('cfSonnet').value, modelOpus: $('cfOpus').value });
// Create or update from the form; the key field is cleared as soon as it is sent, so no secret stays in the page.
async function saveConnection() {
  const body = cfBody();
  const was = cfEditing && connList.connections.find((x) => x.id === cfEditing), n = was && was.baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '') !== body.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/i, '') ? connUsers(was.id).length : 0;
  if (n && await choose('CHANGE THE ADDRESS?', '', `${n} workspace${n > 1 ? 's use' : ' uses'} "${was.name}". A new base URL is another endpoint: ${sessionsNote(n)} Files and worktrees stay.`, [{ value: 'ok', label: 'SAVE AND RESTART', danger: true }]) !== 'ok') return null;
  const c = await connCall(cfEditing ? '/connections/update' : '/connections/create', cfEditing ? { id: cfEditing, ...body } : body);
  if (!c) return null;
  if (n) note(`Sessions of ${n} workspace${n > 1 ? 's' : ''} restarted`);
  $('cfKey').value = ''; cfEditing = c.id; editConnection(connList.connections.find((x) => x.id === c.id), false);
  return c;
}
$('connForm').onsubmit = async (ev) => { ev.preventDefault(); if (await saveConnection()) cfResult('Saved', 'good'); };
$('cfTest').onclick = async () => {
  if (!$('connForm').reportValidity()) return;
  cfResult('Testing…');
  const t = await connCall('/connections/test', { ...(cfEditing ? { id: cfEditing } : {}), ...cfBody() }, false);
  if (!t) return;
  $('connResult').className = t.ok ? 'good' : 'bad';
  $('connResult').replaceChildren(h('div', '', t.ok ? 'All models work' : 'Some models failed'), ...t.results.map((r) => h('div', r.ok ? 'good' : 'bad', `${r.ok ? 'OK' : 'FAIL'} ${r.alias} → ${r.model}${r.ok ? (r.answered && r.answered !== r.model ? ` (answered ${r.answered})` : '') : `: ${r.status ? `HTTP ${r.status} ` : ''}${r.error || 'no answer'}`}`)));
};
// Workspaces whose agents use this connection now: their own pick, or no valid pick and this one is the default ('' = Anthropic login).
const connUsers = (id) => [...wsNames.keys()].filter((w) => { const own = wsConn.get(w); return (own && connList.connections.some((c) => c.id === own) ? own : connList.default ?? '') === id; });
const sessionsNote = (n) => `Agents of ${n} workspace${n > 1 ? 's' : ''} stop and start new sessions without their earlier conversation.`;
async function setDefault(id) {
  const now = connList.default ?? '', n = connUsers(now).filter((w) => !(wsConn.get(w) && connList.connections.some((c) => c.id === wsConn.get(w)))).length;
  if (id === now) return;
  if (n && await choose('CHANGE THE DEFAULT?', '', `${n} workspace${n > 1 ? 's use' : ' uses'} the default connection. ${sessionsNote(n)} Files and worktrees stay.`, [{ value: 'ok', label: 'CHANGE AND RESTART', danger: true }]) !== 'ok') return;
  if (!await connCall('/connections/default', { id })) return;
  const msg = `Default connection: ${connLabel(id || undefined)}${n ? `. Sessions of ${n} workspace${n > 1 ? 's' : ''} restarted` : ''}`;
  cfResult(msg, 'good'); note(msg);
}
$('cfDefault').onclick = () => setDefault(cfEditing);
$('cfDelete').onclick = async () => {
  const c = connList.connections.find((x) => x.id === cfEditing); if (!c) return;
  if (await choose('DELETE CONNECTION', '', `Delete "${c.name}"? Its key is removed from this computer.`, [{ value: 'ok', label: 'DELETE', danger: true }]) !== 'ok') return;
  if (await connCall('/connections/delete', { id: c.id })) closeConnForm();
};
$('cfCancel').onclick = closeConnForm;
$('connAdd').onclick = () => editConnection(null);
$('connections').addEventListener('close', closeConnForm);
export async function openConnections() { await loadConnections(); renderConnections(); closeConnForm(); openDlg($('connections')); }
// Changing it ends every session of the workspace: a transcript must not continue under another provider.
export async function connectionWs(id) {
  await loadConnections();
  const cur = wsConn.get(id) ?? '', d = connList.connections.find((c) => c.id === connList.default);
  const pick = await choose('CONNECTION', `Workspace ${wsNames.get(id) ?? id}. Now: ${connLabel(cur || undefined)}.`, 'How should its agents reach an LLM?', [
    { value: '__default', label: d ? `DEFAULT (${d.name})` : 'ANTHROPIC LOGIN (DEFAULT)' }, ...connList.connections.map((c) => ({ value: c.id, label: c.name }))]);
  if (!pick || (pick === '__default' ? '' : pick) === cur) return;
  if (await choose('RESTART SESSIONS?', '', 'All agents of this workspace stop and start new sessions without their earlier conversation. Files and worktrees stay.', [{ value: 'ok', label: 'CHANGE AND RESTART', danger: true }]) !== 'ok') return;
  const r = await wsPost('/workspaces/connection', { ws: id, connectionId: pick === '__default' ? '' : pick });
  if (!r.ok) toast(`connection failed: ${r.text}`);
  ui.refreshTabs();
}
loadConnections();
