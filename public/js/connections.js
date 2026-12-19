import { postJson } from './api.js';
import { openDlg } from './dlgkit.js';
import { connList, squadList, setConnList } from './state.js';
import { ui } from './ui.js';
import { choose } from './util/choose.js';
import { $, arr, h } from './util/dom.js';
import { fmtTs } from './util/time.js';
import { healthOf } from './health.js';
import { askUnsaved, loadSquads } from './squads.js';

// ---- the Connections dialog: master-detail over the generic connection store (plan 3.12) ----
// The left list holds the built-in Anthropic login row and one rich row per connection; the right pane
// is the form of the picked (or a new) connection: harness, one-line model rows with chevron-expanded
// reset percents, the always-visible effortMap row, and the single TEST CONNECTION button.

const HARNESS = { 'claude-code': 'Claude Code', pi: 'Pi (TBD)', junie: 'Junie (TBD)', codex: 'Codex (TBD)' };
const LOGIN_MODELS = ['haiku', 'sonnet', 'opus']; // the models the built-in Anthropic login serves; sidebar.js and squads.js name the same list
const SOFT_CHIPS = [30, 40, 50, 60];
const HARD_CHIPS = [50, 60, 75, 90];

// The subtitle slot and the footer are not in the dialog markup; the dialog owns them, so this module builds them once.
const connSub = h('small', 'dlg-sub');
$('connections').querySelector('.dlg-title')?.after(connSub);
const connFoot = h('footer', 'dlg-foot', h('div', 'dlg-left'), h('div', 'dlg-right'));
$('connections').append(connFoot);

export async function loadConnections() {
  try { setConnList(await (await fetch('/api/connections', { cache: 'no-store' })).json()); } catch {}
  renderConnections();
}

// Which squads name this connection in their arbiter, roles or logists.
const usedBy = (id) => squadList().filter((s) => s.arbiter?.connection === id || arr(s.roles).some((r) => r.connection === id) || arr(s.logists).some((l) => l.connection === id)).map((s) => s.name);

let cfEditing = null; // connection id being edited, '' = a new one, null = no form open
let draft = null; // the form state: { name, baseUrl, apiKey, harness, models: [...], effortMap }
let dirty = false;
let results = null; // ModelTest[] of the last TEST CONNECTION run, by model id
let testedAt = 0; // when that run finished; 0 = no run in this form
let resultEl = null; // the live result line of the open form (a reload rebuilds it)
let testedEl = null; // the "Tested 14:05, 2 of 3 ok" line in the Models header
const say = (text, cls = '') => { if (resultEl) { resultEl.textContent = text; resultEl.className = `cf-result ${cls}`; } };

const toDraft = (c) => ({
  name: c?.name ?? '', baseUrl: c?.baseUrl ?? '', apiKey: '', harness: c?.harness ?? 'claude-code',
  models: arr(c?.models).map((m) => ({
    id: m.id ?? '', vision: !!m.capabilities?.vision,
    ctx: m.contextWindow != null ? String(m.contextWindow) : '',
    soft: m.reset?.softPercent != null ? String(m.reset.softPercent) : '', hard: m.reset?.hardPercent != null ? String(m.reset.hardPercent) : '',
    pin: m.pricing?.inputUsdPerMtok != null ? String(m.pricing.inputUsdPerMtok) : '', pout: m.pricing?.outputUsdPerMtok != null ? String(m.pricing.outputUsdPerMtok) : '',
    pcache: m.pricing?.cacheReadUsdPerMtok != null ? String(m.pricing.cacheReadUsdPerMtok) : '',
  })),
  effortMap: { low: c?.effortMap?.low ?? '', medium: c?.effortMap?.medium ?? '', high: c?.effortMap?.high ?? '' },
});
const num = (v) => { const n = Number(v); return String(v).trim() !== '' && Number.isFinite(n) ? n : undefined; };
const bodyOf = () => ({
  name: draft.name, baseUrl: draft.baseUrl, apiKey: draft.apiKey, harness: draft.harness,
  models: draft.models.filter((m) => m.id.trim()).map((m) => ({
    id: m.id.trim(), capabilities: { vision: m.vision },
    ...(num(m.ctx) !== undefined ? { contextWindow: num(m.ctx) } : {}),
    ...(num(m.soft) !== undefined || num(m.hard) !== undefined ? { reset: { ...(num(m.soft) !== undefined ? { softPercent: num(m.soft) } : {}), ...(num(m.hard) !== undefined ? { hardPercent: num(m.hard) } : {}) } } : {}),
    ...(num(m.pin) !== undefined || num(m.pout) !== undefined || num(m.pcache) !== undefined ? { pricing: { ...(num(m.pin) !== undefined ? { inputUsdPerMtok: num(m.pin) } : {}), ...(num(m.pout) !== undefined ? { outputUsdPerMtok: num(m.pout) } : {}), ...(num(m.pcache) !== undefined ? { cacheReadUsdPerMtok: num(m.pcache) } : {}) } } : {}),
  })),
  effortMap: Object.fromEntries(Object.entries(draft.effortMap).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
});

// ---- the left list ----
export function renderConnections() {
  if (!$('connections')) return;
  const dot = (c) => { const l = healthOf(c); return h('span', `hdot ${!l ? '' : l.ok ? 'ok' : l.kind === 'rate' || l.kind === 'slow' ? 'minor' : 'major'}`); };
  // hc: the connection the dot reports on; undefined = the Anthropic login, whose outcomes sit under the '' key.
  const rich = (name, m2, used, cur, onclick, hc) => {
    const row = h('button', `cd-row${cur ? ' sel' : ''}${onclick ? '' : ' login'}`,
      h('div', 'cd-txt', h('div', 'cd-name', name), h('div', 'cd-m2', m2), h('div', 'cd-used', used)),
      dot(hc));
    row.type = 'button';
    if (onclick) row.onclick = onclick;
    return row;
  };
  const n = LOGIN_MODELS.length; // the count comes from the login model data, not a literal
  const rows = [rich('Anthropic login', `Built in, ${n} model${n === 1 ? '' : 's'}`, 'Used by default', null, null)];
  for (const c of arr(connList.connections)) {
    const users = usedBy(c.id);
    rows.push(rich(c.name, `${arr(c.models).length} model${arr(c.models).length === 1 ? '' : 's'}, ${HARNESS[c.harness] ?? c.harness}`,
      users.length ? `Used by ${users.join(', ')}` : 'Not used by any squad', cfEditing === c.id ? c.id : null, () => pickRow(c.id), c));
  }
  const add = h('button', 'cd-add', 'ADD CONNECTION');
  add.type = 'button';
  add.disabled = cfEditing !== null;
  add.title = cfEditing !== null ? 'Save or cancel the open form first.' : '';
  add.onclick = () => pickRow('');
  const host = $('connList');
  const kids = [...rows];
  if (!arr(connList.connections).length) kids.push(h('p', 'cd-empty', 'No other connections yet. ADD CONNECTION links a LiteLLM gateway.'));
  kids.push(add);
  host.replaceChildren(...kids);
  renderDetail();
}

async function pickRow(id) {
  if (askResolve) settleAsk(false); // a row click folds the footer question back into the form first
  if (cfEditing !== null && dirty && !await askUnsaved()) return;
  cfEditing = id;
  draft = toDraft(id === '' ? null : arr(connList.connections).find((c) => c.id === id));
  dirty = false;
  results = null;
  testedAt = 0;
  renderConnections();
  $('connDetail').querySelector('input')?.focus();
}

// ---- the right pane: the form of the open connection ----
const inTxt = (val, { ph = '', label = '', cls = '' } = {}) => {
  const i = Object.assign(document.createElement('input'), { value: val ?? '', className: cls });
  i.placeholder = ph;
  if (label) i.setAttribute('aria-label', label);
  return i;
};
const field = (label, input) => h('label', 'cf-f cf-l', label, input); // the input inside the label: getByLabel finds it

function renderDetail() {
  const host = $('connDetail');
  connSub.hidden = cfEditing === null;
  connSub.textContent = cfEditing ? 'Edit connection' : 'New connection';
  if (cfEditing === null) {
    host.replaceChildren(h('p', 'cd-empty', 'Pick a connection on the left to edit it, or press ADD CONNECTION.'));
    // the empty state keeps a CLOSE in the footer (mockup F10); with connections listed the footer stays hidden
    const empty = !arr(connList.connections).length;
    connFoot.hidden = !empty;
    if (empty) {
      const close = h('button', 'btn quiet', 'CLOSE');
      close.type = 'button';
      close.onclick = () => tryClose();
      connFoot.querySelector('.dlg-left').replaceChildren();
      connFoot.querySelector('.dlg-right').replaceChildren(close);
    }
    return;
  }
  connFoot.hidden = false;
  const stored = cfEditing ? arr(connList.connections).find((c) => c.id === cfEditing) : null;
  const form = h('form', 'cf-form');
  form.noValidate = true; // the plain-message result line reports problems, not the browser bubble
  const mark = () => { dirty = true; };

  // NAME + BASE URL on one row, then API KEY + HARNESS
  const name = inTxt(draft.name, { ph: 'Company gateway', label: 'Name' });
  name.maxLength = 60;
  name.oninput = () => { draft.name = name.value; mark(); };
  const url = inTxt(draft.baseUrl, { ph: 'https://litellm.example.com', label: 'Base URL', cls: 'cf-url' });
  url.oninput = () => { draft.baseUrl = url.value; mark(); };
  const key = Object.assign(document.createElement('input'), { type: 'password', value: '', className: '' });
  key.autocomplete = 'new-password';
  key.spellcheck = false;
  key.placeholder = stored?.hasKey ? 'stored, leave empty to keep' : '';
  key.setAttribute('aria-label', 'API key');
  key.required = !stored?.hasKey;
  key.oninput = () => { draft.apiKey = key.value; mark(); };

  // HARNESS: the stubs are visible but disabled; the label carries the "only Claude Code" note.
  const harness = Object.assign(document.createElement('select'), { value: draft.harness });
  for (const [id, label] of Object.entries(HARNESS)) {
    const o = Object.assign(document.createElement('option'), { value: id, textContent: label });
    if (id !== 'claude-code') o.disabled = true;
    harness.append(o);
  }
  harness.onchange = () => { draft.harness = harness.value; mark(); };

  // ---- model rows ----
  const models = h('div', 'cf-models');
  testedEl = h('span', 'cf-tested');
  const test = h('button', 'btn', 'TEST CONNECTION');
  test.type = 'button';
  const mNote = () => `${draft.models.length} model${draft.models.length === 1 ? '' : 's'}, the connection serves these ids`;
  const modelsHead = h('div', 'cf-mcap', h('span', 'cf-l', 'Models'), h('small', 'cf-mnote', mNote()), h('span', 'cf-sp'), testedEl, test);
  const cols = h('div', 'cf-cols',
    h('span'), h('span', 'cf-l', 'Model id'), h('span', 'cf-l c-c', 'Vision'), h('span', 'cf-l c-r', 'Context'),
    h('span', 'cf-l c-r', 'Input $'), h('span', 'cf-l c-r', 'Output $'), h('span', 'cf-l c-r', 'Cache read $'), h('span'));
  const drawModels = () => {
    models.replaceChildren();
    modelsHead.querySelector('.cf-mnote').textContent = mNote();
    cols.hidden = !draft.models.length; // no models, no column header row (mockup F10)
    test.hidden = !draft.models.length; // nothing to test: no button either (mockup F10 card 6)
    if (!draft.models.length) models.append(h('p', 'cd-empty', 'No models yet. ADD MODEL and enter an id your gateway serves.'));
    for (let i = 0; i < draft.models.length; i++) models.append(modelRow(i));
    syncTested();
  };
  const modelRow = (i) => {
    const m = draft.models[i];
    const row = h('div', 'cf-model');
    const softOf = () => num(m.soft) ?? 50, hardOf = () => num(m.hard) ?? 75; // unset percents run at the 50 / 75 defaults
    const sync = () => { // the derived lines without rebuilding the row: the reset summary and the token counts
      summary.textContent = `reset ${softOf()} / ${hardOf()} percent`;
      const ctx = num(m.ctx);
      softLive.textContent = ctx !== undefined ? `= ${Math.round(ctx * softOf() / 100)} tokens of ${ctx}` : `= ${softOf()}% of the window the session reports`;
      hardLive.textContent = ctx !== undefined ? `= ${Math.round(ctx * hardOf() / 100)} tokens of ${ctx}` : `= ${hardOf()}% of the window the session reports`;
      note.textContent = ctx !== undefined
        ? `Share of the ${ctx} token window. Soft: context is summarised. Hard: context is dropped.`
        : 'Soft: context is summarised. Hard: context is dropped.';
      softChips.forEach(([chip, on]) => chip.classList.toggle('on', on()));
      hardChips.forEach(([chip, on]) => chip.classList.toggle('on', on()));
      res?.sync();
    };

    const chev = h('button', 'cf-chev');
    chev.type = 'button';
    chev.setAttribute('aria-label', 'Reset limits');
    chev.setAttribute('aria-expanded', 'false');
    chev.setAttribute('aria-controls', `cf-reset-${i}`);
    const expanded = h('div', 'cf-rx');
    expanded.id = `cf-reset-${i}`;
    const open = (on) => { expanded.hidden = !on; chev.classList.toggle('open', on); chev.setAttribute('aria-expanded', String(on)); };
    chev.onclick = () => open(expanded.hidden);

    const idIn = inTxt(m.id, { ph: 'qwen3-max', label: 'Model id', cls: 'cf-mid' });
    idIn.oninput = () => { m.id = idIn.value; mark(); };
    const vision = Object.assign(document.createElement('input'), { type: 'checkbox', checked: m.vision });
    vision.setAttribute('aria-label', 'Vision');
    vision.onchange = () => { m.vision = vision.checked; mark(); };
    const ctxIn = inTxt(m.ctx, { ph: 'context window', label: 'Context window, tokens', cls: 'cf-num' });
    ctxIn.inputMode = 'numeric';
    ctxIn.oninput = () => { m.ctx = ctxIn.value; mark(); sync(); };
    const pinIn = inTxt(m.pin, { ph: 'in $/M', label: 'Input price, USD per million tokens', cls: 'cf-num' });
    pinIn.inputMode = 'decimal';
    pinIn.oninput = () => { m.pin = pinIn.value; mark(); };
    const poutIn = inTxt(m.pout, { ph: 'out $/M', label: 'Output price, USD per million tokens', cls: 'cf-num' });
    poutIn.inputMode = 'decimal';
    poutIn.oninput = () => { m.pout = poutIn.value; mark(); };
    const pcacheIn = inTxt(m.pcache, { ph: 'optional', label: 'Cache read price, USD per million tokens', cls: 'cf-num' });
    pcacheIn.inputMode = 'decimal';
    pcacheIn.oninput = () => { m.pcache = pcacheIn.value; mark(); };

    // deleting a model row turns the row into an inline confirm, no stacked modal
    const del = h('button', 'cf-mdel', '×');
    del.type = 'button';
    del.setAttribute('aria-label', 'Remove model');
    del.onclick = () => {
      // the row turns into the inline confirm: red tint, the question and KEEP + REMOVE on one line (mockup F2)
      const keep = h('button', 'btn sm quiet', 'KEEP'), remove = h('button', 'btn sm rm', 'REMOVE');
      keep.type = remove.type = 'button';
      keep.onclick = () => drawModels();
      remove.onclick = () => { dirty = true; draft.models.splice(i, 1); drawModels(); };
      row.classList.add('cf-conf');
      row.replaceChildren(h('div', 'cf-confirm', `Remove ${m.id || 'this model'} from this connection?`, h('span', 'cf-sp'), keep, remove));
    };

    row.append(h('div', 'cf-grid', chev, idIn, h('span', 'cf-vis', vision), ctxIn, pinIn, poutIn, pcacheIn, del));

    // the reset panel: percent inputs with the "% of window" unit, preset chips, the live token counts
    const pct = (val, label, chips, set, live) => {
      const inp = inTxt(val, { label, cls: 'cf-num' });
      inp.inputMode = 'numeric';
      const unit = h('span', 'cf-unit', inp, h('span', 'cf-un', '% of window'));
      inp.oninput = () => { set(inp.value); mark(); sync(); };
      const chipEls = [];
      for (const c of chips) {
        const chip = h('button', 'cf-chip', `${c}%`);
        chip.type = 'button';
        chip.onclick = () => { set(String(c)); inp.value = String(c); mark(); sync(); };
        chipEls.push([chip, () => num(inp.value) === c]);
      }
      return { el: h('div', 'cf-pct', h('label', 'cf-l', label), unit, ...chipEls.map(([c]) => c), live), chipEls };
    };
    const softLive = h('span', 'cf-live'), hardLive = h('span', 'cf-live');
    const soft = pct(m.soft, 'Soft limit', SOFT_CHIPS, (v) => (m.soft = v), softLive);
    const hard = pct(m.hard, 'Hard limit', HARD_CHIPS, (v) => (m.hard = v), hardLive);
    const softChips = soft.chipEls, hardChips = hard.chipEls;
    const note = h('p', 'cf-rxnote');
    const summary = h('span', 'cf-msum');
    const res = resultLine(m.id); // the inline TEST result under the row; the cache fields live in the tooltip
    // the tooltip opens under the hovered row, on hover or keyboard focus (mockup F1-tooltip); when no
    // room is left below (the last row at the bottom of the scrolling form) it flips above the row
    const showTip = () => {
      if (!res.tip.textContent) return;
      res.tip.classList.add('open');
      res.tip.classList.toggle('up', res.tip.getBoundingClientRect().bottom > host.getBoundingClientRect().bottom);
    };
    const hideTip = () => res.tip.classList.remove('open');
    pcacheIn.addEventListener('pointerenter', showTip);
    pcacheIn.addEventListener('pointerleave', hideTip);
    pcacheIn.addEventListener('focus', showTip);
    pcacheIn.addEventListener('blur', hideTip);
    // the card also opens over the result line itself, like the mockup (FINAL.md F1-tooltip); the
    // cache-field focus/blur pair above stays for keyboard users. Bound on the row only: leaving
    // res.el for the blank part of the row must not close the card mid-row.
    const resline = h('div', 'cf-resline', res.el, summary);
    resline.addEventListener('pointerenter', showTip);
    resline.addEventListener('pointerleave', hideTip);
    expanded.append(note, soft.el, hard.el);
    open(false);
    row.append(resline, expanded, res.tip);
    sync();
    return row;
  };
  // The inline result of the last TEST CONNECTION run for one model id, plus the custom tooltip card that
  // opens over the row's cache-read cell (mockup F1-tooltip): the outcome line, the caption and the cache
  // fields with thousands separators. With no cache fields the card still names what the gateway reported.
  const resultLine = (id) => {
    const el = h('span', 'cf-mres');
    const tip = h('div', 'cf-tip');
    const sync = () => {
      const r = (results ?? []).find((x) => x.model === id);
      el.replaceChildren();
      tip.replaceChildren();
      el.classList.remove('good', 'bad');
      if (!r) return;
      el.classList.add(r.ok ? 'good' : 'bad');
      const out = r.ok ? `ok${r.answered && r.answered !== r.model ? `, answered ${r.answered}` : ''}` : `failed: ${r.status ? `HTTP ${r.status} ` : ''}${r.error || 'no answer'}`;
      el.textContent = out;
      const nf = (n) => n.toLocaleString('en-US');
      tip.append(h('b', '', `${r.model}: ${out}`), h('i', '', 'Usage reported by the gateway'));
      if (r.cacheCreationTokens != null || r.cacheReadTokens != null)
        tip.append(h('span', 'cf-tln', 'cache_creation_input_tokens', h('b', '', nf(r.cacheCreationTokens ?? 0))), h('span', 'cf-tln', 'cache_read_input_tokens', h('b', '', nf(r.cacheReadTokens ?? 0))));
    };
    sync();
    return { el, tip, sync };
  };
  // "Tested 14:05, 2 of 3 ok" in the Models header; ok counts the rows that answered.
  const syncTested = () => {
    if (!testedEl) return;
    const n = arr(results).length, ok = arr(results).filter((r) => r.ok).length;
    testedEl.textContent = n && testedAt ? `Tested ${fmtTs(testedAt)}, ${ok} of ${n} ok` : '';
  };

  const addModel = h('button', 'btn sm cf-add', 'ADD MODEL');
  addModel.type = 'button';
  addModel.onclick = () => { dirty = true; draft.models.push({ id: '', vision: false, ctx: '', soft: '', hard: '', pin: '', pout: '', pcache: '' }); drawModels(); mark(); };

  // the effortMap row: always visible, three inputs; empty value = the identity mapping
  const eff = h('div', 'cf-eff');
  const effIn = (k, ph) => {
    const i = inTxt(draft.effortMap[k], { ph, label: `${k} sends` });
    i.oninput = () => { draft.effortMap[k] = i.value; mark(); };
    return field(`${k[0].toUpperCase()}${k.slice(1)} sends`, i);
  };
  eff.append(effIn('low', 'low'), effIn('medium', 'medium'), effIn('high', 'high'));

  // the actions and the plain-message result line
  const result = h('p', 'cf-result');
  result.setAttribute('role', 'status');
  resultEl = result; // a reload rebuilds the form; the result line follows the live one
  const call = async (path, data) => {
    const r = await postJson(path, data).catch((e) => e);
    if (r instanceof Error) return say(`${path.slice(1)} failed: ${r.message}`, 'bad'), null;
    const text = await r.text();
    if (!r.ok) { say(text || `failed (${r.status})`, 'bad'); return null; }
    return text ? JSON.parse(text) : {};
  };

  // the footer: DELETE CONNECTION on the left, CANCEL and SAVE on the right (mockup F1)
  const save = h('button', 'btn pri', 'SAVE');
  save.type = 'button';
  const del = h('button', 'btn danger cf-del', 'DELETE CONNECTION');
  del.type = 'button';
  del.hidden = !stored;
  const cancel = h('button', 'btn', 'CANCEL');
  cancel.type = 'button';
  connFoot.querySelector('.dlg-left').replaceChildren(del);
  connFoot.querySelector('.dlg-right').replaceChildren(cancel, save);

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const c = await call(cfEditing ? '/api/connections/update' : '/api/connections/create', cfEditing ? { id: cfEditing, ...bodyOf() } : bodyOf());
    if (!c) return;
    dirty = false;
    results = null;
    testedAt = 0;
    cfEditing = c.id;
    await loadConnections();
    say('Saved', 'good');
  };
  save.onclick = () => form.requestSubmit();
  test.onclick = async () => {
    const t = await call('/api/connections/probe', { ...(cfEditing ? { id: cfEditing } : {}), ...bodyOf() });
    if (!t) return;
    results = arr(t.results);
    testedAt = Date.now();
    drawModels(); // the rows re-read `results`; the cache fields stay in the row tooltips
  };
  del.onclick = async () => {
    const c = arr(connList.connections).find((x) => x.id === cfEditing);
    if (!c) return;
    if (await choose('DELETE CONNECTION', '', `Delete "${c.name}"? Its key is removed from this computer.`, [{ value: 'ok', label: 'DELETE', danger: true }]) !== 'ok') return;
    if (await call('/api/connections/delete', { id: c.id })) { closeConnForm(); await loadConnections(); }
  };
  cancel.onclick = async () => { if (dirty && !await askUnsaved()) return; closeConnForm(); renderConnections(); };

  form.append(
    h('div', 'cf-row', field('Name', name), field('Base URL', url)),
    h('div', 'cf-row', field('API key', key), field('Harness (only Claude Code for now)', harness)),
    modelsHead, cols, models, addModel,
    h('div', 'cf-mcap', h('span', 'cf-l', 'Effort map'), h('small', 'cf-mnote', 'words this connection understands for each Jarvis effort')),
    eff, result);
  host.replaceChildren(form);
  drawModels();
}

function closeConnForm() { cfEditing = null; draft = null; dirty = false; results = null; testedAt = 0; }

// The unsaved-changes ask of this dialog is its own footer, not the shared #choice overlay (mockup F2):
// the footer turns into the question "Unsaved changes:" with DISCARD and KEEP EDITING; the close X stays.
let askResolve = null; // the pending footer question: DISCARD resolves true, KEEP EDITING false
const settleAsk = (v) => { const r = askResolve; askResolve = null; if (cfEditing !== null) renderDetail(); r?.(v); };
const askInFoot = () => new Promise((resolve) => {
  askResolve = resolve;
  const q = h('span', 'cf-fq', 'Unsaved changes:');
  const discard = h('button', 'btn danger', 'DISCARD');
  discard.type = 'button';
  const keep = h('button', 'btn pri', 'KEEP EDITING');
  keep.type = 'button';
  discard.onclick = () => settleAsk(true);
  keep.onclick = () => settleAsk(false);
  connFoot.querySelector('.dlg-left').replaceChildren(q, discard, keep);
  connFoot.querySelector('.dlg-right').replaceChildren();
});

// Closing the dialog with unsaved form edits asks in the footer; DISCARD throws the edits away.
async function tryClose() {
  if (cfEditing !== null && dirty && !await askInFoot()) return;
  closeConnForm();
  renderConnections();
  $('connections').close();
}
$('connections').addEventListener('cancel', (ev) => { ev.preventDefault(); tryClose(); }); // Esc
$('connections').querySelector('.dlg-x').onclick = tryClose;
$('connections').addEventListener('close', () => { closeConnForm(); });
Object.assign(ui, { renderConnections }); // squads.js: the used-by lines follow a squads reload

loadConnections(); // at load: the #via label names the arbiter connection

export async function openConnections() {
  await Promise.all([loadConnections(), loadSquads()]); // the used-by lines name squads
  renderConnections();
  openDlg($('connections'));
}
