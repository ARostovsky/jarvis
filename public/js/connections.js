import { postJson } from './api.js';
import { openDlg, rowOf, sec } from './dlgkit.js';
import { connList, squadList, setConnList } from './state.js';
import { ui } from './ui.js';
import { choose } from './util/choose.js';
import { $, arr, h } from './util/dom.js';
import { fmtTs } from './util/time.js';
import { healthOf } from './health.js';
import { askUnsaved, loadSquads } from './squads.js';

// ---- the Connections dialog: master-detail over the generic connection store (plan 3.12) ----
// The left list holds the built-in Anthropic login row and one rich row per connection (each with its
// health dot, explained by the legend at the bottom); the right pane is the form of the picked (or a
// new) connection on the Squads General section pattern (Q24 B): Identity, Endpoint (Base URL, API
// key, TEST CONNECTION with its inline answer), Models (unit-labeled table, the labeled Context
// limits expander) and the always-visible Effort map rows with the example line.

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
// POST with the plain-message result line: null on failure, the parsed body on success. Shared by both panes.
const call = async (path, data) => {
  const r = await postJson(path, data).catch((e) => e);
  if (r instanceof Error) return say(`${path.slice(1)} failed: ${r.message}`, 'bad'), null;
  const text = await r.text();
  if (!r.ok) { say(text || `failed (${r.status})`, 'bad'); return null; }
  return text ? JSON.parse(text) : {};
};

const toDraft = (c) => ({
  name: c?.name ?? '', baseUrl: c?.baseUrl ?? '', apiKey: '', harness: c?.harness ?? 'claude-code',
  models: arr(c?.models).map((m) => ({
    id: m.id ?? '', label: m.label ?? '', vision: !!m.capabilities?.vision,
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
    id: m.id.trim(), ...(m.label.trim() ? { label: m.label.trim() } : {}), capabilities: { vision: m.vision },
    ...(num(m.ctx) !== undefined ? { contextWindow: num(m.ctx) } : {}),
    ...(num(m.soft) !== undefined || num(m.hard) !== undefined ? { reset: { ...(num(m.soft) !== undefined ? { softPercent: num(m.soft) } : {}), ...(num(m.hard) !== undefined ? { hardPercent: num(m.hard) } : {}) } } : {}),
    ...(num(m.pin) !== undefined || num(m.pout) !== undefined || num(m.pcache) !== undefined ? { pricing: { ...(num(m.pin) !== undefined ? { inputUsdPerMtok: num(m.pin) } : {}), ...(num(m.pout) !== undefined ? { outputUsdPerMtok: num(m.pout) } : {}), ...(num(m.pcache) !== undefined ? { cacheReadUsdPerMtok: num(m.pcache) } : {}) } } : {}),
  })),
  effortMap: Object.fromEntries(Object.entries(draft.effortMap).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
});

// ---- the built-in Anthropic login pane (Q52 B): read-only identity + the editable Settings block ----
// The login is not a stored connection (key ''), so it never gets the connection form: its own pane saves
// only the effort map and the per-model context limits into the server's login settings record.
const LOGIN = '@login'; // sentinel for the login row; real ids are c-<hex>, so it can never collide
const loginDraft = () => ({
  effortMap: { low: connList.login?.effortMap?.low ?? '', medium: connList.login?.effortMap?.medium ?? '', high: connList.login?.effortMap?.high ?? '' },
  models: LOGIN_MODELS.map((id) => {
    const m = arr(connList.login?.models).find((x) => x.id === id);
    return {
      id,
      ctx: m?.contextWindow != null ? String(m.contextWindow) : '',
      soft: m?.reset?.softPercent != null ? String(m.reset.softPercent) : '', hard: m?.reset?.hardPercent != null ? String(m.reset.hardPercent) : '',
    };
  }),
});
const loginBodyOf = () => ({
  effortMap: Object.fromEntries(Object.entries(draft.effortMap).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
  models: draft.models.map((m) => ({
    id: m.id,
    ...(num(m.ctx) !== undefined ? { contextWindow: num(m.ctx) } : {}),
    ...(num(m.soft) !== undefined || num(m.hard) !== undefined ? { reset: { ...(num(m.soft) !== undefined ? { softPercent: num(m.soft) } : {}), ...(num(m.hard) !== undefined ? { hardPercent: num(m.hard) } : {}) } } : {}),
  })).filter((m) => m.contextWindow !== undefined || m.reset !== undefined), // an empty row stores nothing
});
const mark = () => { dirty = true; };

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
  // the login row opens its own pane (Q52 B); it keeps the .login class for its muted list styling
  const loginRow = rich('Anthropic login', `Built in, ${n} model${n === 1 ? '' : 's'}`, 'Used by default', cfEditing === LOGIN ? LOGIN : null, () => pickRow(LOGIN), null);
  loginRow.classList.add('login');
  const rows = [loginRow];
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
  kids.push(h('p', 'cd-legend', 'reachable at last check')); // the dot of every row explained (Q24 B)
  host.replaceChildren(...kids);
  renderDetail();
}

async function pickRow(id) {
  if (askResolve) settleAsk(false); // a row click folds the footer question back into the form first
  if (cfEditing !== null && dirty && !await askUnsaved()) return;
  cfEditing = id;
  draft = id === LOGIN ? loginDraft() : toDraft(id === '' ? null : arr(connList.connections).find((c) => c.id === id));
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
// The Squads General section pattern (Q24 B) now lives in dlgkit (sec/rowOf), shared with the Runners
// and Metric collectors Settings tabs.
// A middle-truncated URL: both ends of the host stay readable (Q24 B), the full value sits in the tooltip.
const midTrunc = (s, max = 60) => (s.length <= max ? s : `${s.slice(0, 36)}…${s.slice(-18)}`);
// One effort-map field row; empty value = the identity mapping. Shared by both panes.
const effIn = (k, ph) => {
  const i = inTxt(draft.effortMap[k], { ph, label: `${k} sends`, cls: 'cf-w140' });
  i.oninput = () => { draft.effortMap[k] = i.value; mark(); };
  return rowOf(`${k[0].toUpperCase()}${k.slice(1)} sends`, i);
};
// A percent input with the "% of window" unit, its preset chips and the live token recount; the sync
// callback redraws the derived lines of its row. Shared by the stored model rows and the login limit rows.
const pctInput = (val, label, chips, set, live, sync) => {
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
  return { el: h('div', 'cf-pct', h('label', 'cf-l', label), unit, h('span', 'cf-chips', ...chipEls.map(([c]) => c)), live), chipEls };
};

function renderDetail() {
  const host = $('connDetail');
  connSub.hidden = cfEditing === null;
  connSub.textContent = cfEditing === LOGIN ? 'Anthropic login' : cfEditing ? 'Edit connection' : 'New connection';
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
  if (cfEditing === LOGIN) return renderLoginPane();
  connFoot.hidden = false;
  const stored = cfEditing ? arr(connList.connections).find((c) => c.id === cfEditing) : null;
  const form = h('form', 'cf-form');
  form.noValidate = true; // the plain-message result line reports problems, not the browser bubble

  // ---- Identity: Name, Harness ----
  const name = inTxt(draft.name, { ph: 'Company gateway', label: 'Name' });
  name.maxLength = 60;
  name.oninput = () => { draft.name = name.value; mark(); };
  // HARNESS is read-only text (Q24 B): only Claude Code exists, a one-choice select reads as editable.
  const harnessRo = h('span', 'cf-ro', HARNESS[draft.harness] ?? 'Claude Code');
  const harnessNote = h('span', 'cf-ro-note', 'only one for now');

  // ---- Endpoint: Base URL, API key, TEST CONNECTION with its inline result ----
  const url = inTxt(draft.baseUrl, { ph: 'https://litellm.example.com', label: 'Base URL', cls: 'cf-url' });
  const urlSnap = h('button', 'cf-urlsnap'); // the middle-truncated stand-in over the unfocused, overflowing field
  urlSnap.type = 'button';
  urlSnap.tabIndex = -1; // not a tab stop: the input is
  urlSnap.hidden = true;
  const syncUrl = () => {
    const over = document.activeElement !== url && url.scrollWidth > url.clientWidth + 1;
    urlSnap.hidden = !over;
    if (over) { urlSnap.textContent = midTrunc(draft.baseUrl); urlSnap.title = draft.baseUrl; }
  };
  urlSnap.onclick = () => url.focus();
  url.addEventListener('focus', () => { urlSnap.hidden = true; });
  url.addEventListener('blur', syncUrl);
  url.oninput = () => { draft.baseUrl = url.value; mark(); syncUrl(); };
  const urlHost = h('span', 'cf-urlhost', url, urlSnap);
  const key = Object.assign(document.createElement('input'), { type: 'password', value: '', className: 'secret' }); // the shared secret/token field class, also the collectors env values
  key.autocomplete = 'new-password';
  key.spellcheck = false;
  key.placeholder = stored?.hasKey ? 'stored, leave empty to keep' : '';
  key.setAttribute('aria-label', 'API key');
  key.required = !stored?.hasKey;
  key.oninput = () => { draft.apiKey = key.value; mark(); };
  testedEl = h('span', 'cf-tested');
  const test = h('button', 'btn', 'TEST CONNECTION');
  test.type = 'button';
  const testRes = h('span', 'cf-tres');
  const testSay = () => { // the green inline answer next to the button (Q24 B): "OK: 2 models"
    const n = arr(results).length, ok = arr(results).filter((r) => r.ok).length;
    testRes.textContent = !n ? '' : ok === n ? `OK: ${n} model${n === 1 ? '' : 's'}` : `${ok} of ${n} ok`;
    testRes.className = `cf-tres${n ? (ok === n ? ' good' : ' part') : ''}`;
  };

  // ---- model rows ----
  const models = h('div', 'cf-models');
  const modelsCap = h('p', 'se-sec-c', ''); // the live caption of the Models section
  const cols = h('div', 'cf-cols',
    h('span', 'cf-l', 'Model id'), h('span', 'cf-l', 'Label'), h('span', 'cf-l c-c', 'Vision'), h('span', 'cf-l c-r', 'Context'),
    h('span', 'cf-l c-r', 'In $/M'), h('span', 'cf-l c-r', 'Out $/M'), h('span', 'cf-l c-r', 'Cache $/M'), h('span'));
  const drawModels = () => {
    models.replaceChildren();
    modelsCap.textContent = `Ids this connection serves. ${draft.models.length} model${draft.models.length === 1 ? '' : 's'}. An empty Label shows the id.`;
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
    const sync = () => { // the derived lines without rebuilding the row: the expander caption and the token counts
      xpCap.textContent = `summarises at ${softOf()}%, drops at ${hardOf()}% of context`; // the effect, not the mechanism (Q24 B)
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

    // the labeled Context limits expander (Q24 B): the caption names the effect, the panel holds the inputs
    const xpCap = h('span', 'cf-xp-c');
    const xp = h('button', 'cf-xp', h('span', 'cf-xp-t', 'Context limits'), xpCap);
    xp.type = 'button';
    xp.setAttribute('aria-expanded', 'false');
    xp.setAttribute('aria-controls', `cf-reset-${i}`);
    const expanded = h('div', 'cf-rx');
    expanded.id = `cf-reset-${i}`;
    const open = (on) => { expanded.hidden = !on; xp.classList.toggle('open', on); xp.setAttribute('aria-expanded', String(on)); };
    xp.onclick = () => open(expanded.hidden);

    const idIn = inTxt(m.id, { ph: 'qwen3-max', label: 'Model id', cls: 'cf-mid' });
    idIn.title = m.id; // the column ellipsises long ids: the full value rides the tooltip
    // The display label: its ghost text is the id (the default value, so the untouched state reads as "id");
    // a custom label replaces the id everywhere in the UI, the id stays reachable in tooltips.
    const labIn = inTxt(m.label, { ph: m.id || 'id', label: 'Display label' });
    labIn.maxLength = 60;
    labIn.title = m.id ? `Empty shows the model id (${m.id}).` : 'Empty shows the model id.';
    const syncLab = () => {
      labIn.placeholder = m.id || 'id';
      labIn.title = m.id ? `Empty shows the model id (${m.id}).` : 'Empty shows the model id.';
    };
    labIn.oninput = () => { m.label = labIn.value; mark(); };
    idIn.oninput = () => { m.id = idIn.value; idIn.title = idIn.value; syncLab(); mark(); };
    const vision = Object.assign(document.createElement('input'), { type: 'checkbox', checked: m.vision });
    vision.setAttribute('aria-label', 'Vision');
    vision.onchange = () => { m.vision = vision.checked; mark(); };
    // the numeric columns ellipsise: the title tooltip always carries the whole value, synced on input
    const numIn = (key, o, mode, onEdit) => {
      const i = inTxt(m[key], o);
      i.inputMode = mode;
      i.title = i.value;
      i.oninput = () => { m[key] = i.value; i.title = i.value; mark(); onEdit?.(); };
      return i;
    };
    const ctxIn = numIn('ctx', { ph: 'window', label: 'Context window, tokens', cls: 'cf-num' }, 'numeric', sync);
    const pinIn = numIn('pin', { ph: 'in $/M', label: 'Input price, USD per million tokens', cls: 'cf-num' }, 'decimal');
    const poutIn = numIn('pout', { ph: 'out $/M', label: 'Output price, USD per million tokens', cls: 'cf-num' }, 'decimal');
    const pcacheIn = numIn('pcache', { ph: 'optional', label: 'Cache read price, USD per million tokens', cls: 'cf-num' }, 'decimal');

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

    row.append(h('div', 'cf-grid', idIn, labIn, h('span', 'cf-vis', vision), ctxIn, pinIn, poutIn, pcacheIn, del));

    // the reset panel: percent inputs with the "% of window" unit, preset chips, the live token counts
    const pct = (val, label, chips, set, live) => pctInput(val, label, chips, set, live, sync);
    const softLive = h('span', 'cf-live'), hardLive = h('span', 'cf-live');
    const soft = pct(m.soft, 'Soft limit', SOFT_CHIPS, (v) => (m.soft = v), softLive);
    const hard = pct(m.hard, 'Hard limit', HARD_CHIPS, (v) => (m.hard = v), hardLive);
    const softChips = soft.chipEls, hardChips = hard.chipEls;
    const note = h('p', 'cf-rxnote');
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
    const resline = h('div', 'cf-resline', res.el);
    resline.addEventListener('pointerenter', showTip);
    resline.addEventListener('pointerleave', hideTip);
    expanded.append(note, soft.el, hard.el);
    open(false);
    row.append(resline, xp, expanded, res.tip);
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
  addModel.onclick = () => { dirty = true; draft.models.push({ id: '', label: '', vision: false, ctx: '', soft: '', hard: '', pin: '', pout: '', pcache: '' }); drawModels(); mark(); };
  const mfoot = h('div', 'cf-mfoot', testedEl, h('span', 'cf-sp'), addModel);

  // the effortMap rows: always visible; empty value = the identity mapping
  const effExample = h('p', 'cf-ex', "Example: an arbiter at medium effort sends 'high' to this connection. An empty field passes the effort word unchanged.");

  // the actions and the plain-message result line
  const result = h('p', 'cf-result');
  result.setAttribute('role', 'status');
  resultEl = result; // a reload rebuilds the form; the result line follows the live one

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
    testSay();
  };
  del.onclick = async () => {
    const c = arr(connList.connections).find((x) => x.id === cfEditing);
    if (!c) return;
    if (await choose('DELETE CONNECTION', '', `Delete "${c.name}"? Its key is removed from this computer.`, [{ value: 'ok', label: 'DELETE', danger: true }]) !== 'ok') return;
    if (await call('/api/connections/delete', { id: c.id })) { closeConnForm(); await loadConnections(); }
  };
  cancel.onclick = async () => { if (dirty && !await askUnsaved()) return; closeConnForm(); renderConnections(); };

  form.append(
    sec('Identity', 'Name and harness.', false,
      rowOf('Name', name),
      rowOf('Harness', harnessRo, harnessNote)),
    sec('Endpoint', 'Where to connect and the key.', false,
      rowOf('Base URL', urlHost),
      rowOf('API key', key),
      h('div', 'se-row', h('span', 'se-l'), h('div', 'se-f', test, testRes))),
    sec('Models', modelsCap, true, cols, models, mfoot),
    sec('Effort map', 'Words this connection understands for each Jarvis effort.', false,
      effIn('low', 'low'), effIn('medium', 'medium'), effIn('high', 'high'), effExample),
    result);
  host.replaceChildren(form);
  drawModels();
  testSay();
  requestAnimationFrame(syncUrl); // the input measures its overflow only once the form is in the document
}

function closeConnForm() { cfEditing = null; draft = null; dirty = false; results = null; testedAt = 0; }

// ---- the login pane (Q52 B): read-only identity rows, then the editable Settings block ----
// The identity rows are plain facts (cf-ro), never disabled form fields: this row is the absence of a stored
// connection, so name, endpoint, key, harness and the model list have nothing to edit (option C was rejected).
// SAVE writes only the Settings block to /api/connections/login/update, the record keyed by the empty string.
function renderLoginPane() {
  const host = $('connDetail');
  connFoot.hidden = false;
  const l = healthOf(undefined); // the login's outcomes sit under the '' key
  const dotCls = !l ? '' : l.ok ? 'ok' : l.kind === 'rate' || l.kind === 'slow' ? 'minor' : 'major';
  const head = h('div', 'lg-head', h('span', dotCls ? `hdot ${dotCls}` : 'hdot'), h('span', 'lg-name', 'Anthropic login'), h('span', 'chip', 'Built in'));
  const ro = (text) => h('span', 'cf-ro', text);
  const healthText = !l ? 'nothing ran through it yet' : `${l.ok ? 'ok' : l.kind ?? 'failed'}, last run ${fmtTs(l.at)}`;

  // one per-model limit row: the fixed id in mono, the window input, the same Context limits expander
  // (percent inputs, preset chips, live recount) a stored connection's model row gets
  const limitRow = (m) => {
    const row = h('div', 'cf-model lg-limit');
    const softOf = () => num(m.soft) ?? 50, hardOf = () => num(m.hard) ?? 75; // unset percents run at the 50 / 75 defaults
    const sync = () => {
      xpCap.textContent = `summarises at ${softOf()}%, drops at ${hardOf()}% of context`;
      const ctx = num(m.ctx);
      softLive.textContent = ctx !== undefined ? `= ${Math.round(ctx * softOf() / 100)} tokens of ${ctx}` : `= ${softOf()}% of the window the session reports`;
      hardLive.textContent = ctx !== undefined ? `= ${Math.round(ctx * hardOf() / 100)} tokens of ${ctx}` : `= ${hardOf()}% of the window the session reports`;
      note.textContent = ctx !== undefined
        ? `Share of the ${ctx} token window. Soft: context is summarised. Hard: context is dropped.`
        : 'Soft: context is summarised. Hard: context is dropped.';
      softChips.forEach(([chip, on]) => chip.classList.toggle('on', on()));
      hardChips.forEach(([chip, on]) => chip.classList.toggle('on', on()));
    };
    const xpCap = h('span', 'cf-xp-c');
    const xp = h('button', 'cf-xp', h('span', 'cf-xp-t', 'Context limits'), xpCap);
    xp.type = 'button';
    xp.setAttribute('aria-label', `Context limits of ${m.id}`);
    xp.setAttribute('aria-expanded', 'false');
    xp.setAttribute('aria-controls', `lg-reset-${m.id}`);
    const expanded = h('div', 'cf-rx');
    expanded.id = `lg-reset-${m.id}`;
    const open = (on) => { expanded.hidden = !on; xp.classList.toggle('open', on); xp.setAttribute('aria-expanded', String(on)); };
    xp.onclick = () => open(expanded.hidden);
    const ctxIn = inTxt(m.ctx, { ph: 'context window', label: `Context window of ${m.id}, tokens`, cls: 'cf-num' });
    ctxIn.inputMode = 'numeric';
    ctxIn.oninput = () => { m.ctx = ctxIn.value; mark(); sync(); };
    const softLive = h('span', 'cf-live'), hardLive = h('span', 'cf-live');
    const soft = pctInput(m.soft, 'Soft limit', SOFT_CHIPS, (v) => (m.soft = v), softLive, sync);
    const hard = pctInput(m.hard, 'Hard limit', HARD_CHIPS, (v) => (m.hard = v), hardLive, sync);
    const softChips = soft.chipEls, hardChips = hard.chipEls;
    const note = h('p', 'cf-rxnote');
    expanded.append(note, soft.el, hard.el);
    open(false);
    row.append(h('div', 'cf-grid lg-grid', h('span', 'cf-mid', m.id), ctxIn, xp), expanded);
    sync();
    return row;
  };

  // the actions and the plain-message result line, like the stored form
  const result = h('p', 'cf-result');
  result.setAttribute('role', 'status');
  resultEl = result;
  const save = h('button', 'btn pri', 'SAVE');
  save.type = 'button';
  const cancel = h('button', 'btn', 'CANCEL');
  cancel.type = 'button';
  connFoot.querySelector('.dlg-left').replaceChildren();
  connFoot.querySelector('.dlg-right').replaceChildren(cancel, save);
  save.onclick = async () => {
    if (!await call('/api/connections/login/update', loginBodyOf())) return;
    dirty = false;
    await loadConnections(); // re-reads the record and rebuilds this pane from what the server kept
    draft = loginDraft();
    say('Saved', 'good');
  };
  cancel.onclick = async () => { if (dirty && !await askUnsaved()) return; closeConnForm(); renderConnections(); };

  const pane = h('form', 'cf-form');
  pane.noValidate = true;
  pane.onsubmit = (ev) => { ev.preventDefault(); save.onclick(); };
  pane.append(
    head,
    sec('Identity', 'What this row is. Nothing here is editable.', false,
      rowOf('What it is', ro('Your own Claude CLI login; not a stored connection')),
      rowOf('Auth', ro('your Claude CLI login (the CLI keeps the token)')),
      rowOf('Harness', ro('Claude Code')),
      rowOf('Models', ro(LOGIN_MODELS.join(', '))),
      rowOf('Health', h('span', dotCls ? `hdot ${dotCls}` : 'hdot'), ro(healthText)),
      rowOf('Used by', ro('every squad that picks no connection'))),
    sec('Settings', 'The only editable part of this row.', false,
      effIn('low', 'low'), effIn('medium', 'medium'), effIn('high', 'high'),
      h('p', 'cf-ex', "Example: an arbiter at medium effort sends 'high' under the login. An empty field passes the effort word unchanged."),
      h('div', 'lg-models', ...draft.models.map(limitRow))),
    result);
  host.replaceChildren(pane);
}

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
Object.assign(ui, { renderConnections, openConnections }); // squads.js: the used-by lines and the effort-map popover link

loadConnections(); // at load: the #via label names the arbiter connection

export async function openConnections() {
  await Promise.all([loadConnections(), loadSquads()]); // the used-by lines name squads
  renderConnections();
  openDlg($('connections'));
}
