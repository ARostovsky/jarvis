import { busyClick, postJson } from './api.js';
import { openDlg, rowOf, saveSync, sec } from './dlgkit.js';
import { connList, squadList, setConnList, squadsStore } from './state.js';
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
// limits expander), the always-visible Effort map rows with the example line and the Context prompt
// section. The login pane is the same form wholesale (Q2 C): read-only Identity without the Models
// row, a read-only endpoint block with a disabled TEST CONNECTION, the shared models table, Settings
// with the effort map, and the same Context prompt section keyed by the reserved login id.

const HARNESS = { 'claude-code': 'Claude Code', pi: 'Pi (TBD)', junie: 'Junie (TBD)', codex: 'Codex (TBD)' };
const SOFT_CHIPS = [30, 40, 50, 60];
const HARD_CHIPS = [50, 60, 75, 90];
// The inherited defaults of an unset percent (src/agents/reset.ts resetEntry): the form shows one as
// the empty field's ghost and its lit preset chip, so the row reads the effective percent also when the
// record itself carries none.
const SOFT_DEF = 50, HARD_DEF = 75;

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

// The squads whose no-connection arbiter, roles or logists name this model of the Anthropic login: the
// client twin of the server's loginModelReferrers, the affected list of the login swap confirm.
const loginModelUsers = (id) => squadList().flatMap((s) => {
  const names = [
    ...(s.arbiter && !s.arbiter.connection && s.arbiter.model === id ? ['arbiter'] : []),
    ...arr(s.roles).filter((r) => !r.connection && r.model === id).map((r) => `role ${r.id}`),
    ...arr(s.logists).filter((l) => !l.connection && l.model === id).map((l) => `logist ${l.id}`),
  ];
  return names.length ? [`${s.name}: ${names.join(', ')}`] : [];
});

let cfEditing = null; // connection id being edited, '' = a new one, null = no form open
let draft = null; // the form state: { name, baseUrl, apiKey, harness, models: [...], effortMap, contextPrompt }
let dirty = false;
let cfSave = null; // the open pane's SAVE; mark() and the dirty resets keep it ghost+disabled while the form is clean (the connstyle rule)
const syncSave = () => { if (cfSave) saveSync(cfSave, dirty); };
let results = null; // ModelTest[] of the last TEST CONNECTION run, by model id
let testedAt = 0; // when that run finished; 0 = no run in this form
let probeSeq = 0; // numbers the probes: a row switch drops a stale answer before it paints (the prefillSeq pattern)
let resultEl = null; // the live result line of the open form (a reload rebuilds it)
const say = (text, cls = '') => { if (resultEl) { resultEl.textContent = text; resultEl.className = `cf-result ${cls}`; } };
// POST with the plain-message result line: null on failure, the parsed body on success. Shared by both panes.
const call = async (path, data) => {
  const r = await postJson(path, data).catch((e) => e);
  if (r instanceof Error) return say(`${path.slice(1)} failed: ${r.message}`, 'bad'), null;
  const text = await r.text();
  if (!r.ok) { say(text || `failed (${r.status})`, 'bad'); return null; }
  return text ? JSON.parse(text) : {};
};

// One model entry into the editable row shape both panes use. `login` reads the capabilities with
// the login's own defaults (an entry without a capabilities block counts as vision and web on; the
// server materializes the block on read, so the default only matters for a record that predates it),
// a stored entry reads them as written. `orig` is the id the row loaded with: an edited id is a swap
// the login save may have to warn about and carry (never sent in a stored-connection body).
const draftRow = (m, login) => ({
  id: m.id ?? '', orig: m.id ?? '', label: m.label ?? '',
  vision: login ? m.capabilities?.vision ?? true : !!m.capabilities?.vision,
  web: login ? m.capabilities?.websearch ?? true : !!m.capabilities?.websearch,
  think: m.thinking !== false, // lit = thinking on; the absence of the flag is the model's default
  ctx: m.contextWindow != null ? String(m.contextWindow) : '',
  soft: m.reset?.softPercent != null ? String(m.reset.softPercent) : '', hard: m.reset?.hardPercent != null ? String(m.reset.hardPercent) : '',
  pin: m.pricing?.inputUsdPerMtok != null ? String(m.pricing.inputUsdPerMtok) : '', pout: m.pricing?.outputUsdPerMtok != null ? String(m.pricing.outputUsdPerMtok) : '',
  pcache: m.pricing?.cacheReadUsdPerMtok != null ? String(m.pricing.cacheReadUsdPerMtok) : '',
});
const toDraft = (c) => ({
  name: c?.name ?? '', baseUrl: c?.baseUrl ?? '', apiKey: '', harness: c?.harness ?? 'claude-code',
  models: arr(c?.models).map((m) => draftRow(m, false)),
  effortMap: { low: c?.effortMap?.low ?? '', medium: c?.effortMap?.medium ?? '', high: c?.effortMap?.high ?? '' },
  // the context prompt lives in the squads store (one text per connection id), not in the connection body
  contextPrompt: c ? (squadsStore?.contextPrompts?.[c.id] ?? '') : '',
});
const num = (v) => { const n = Number(v); return String(v).trim() !== '' && Number.isFinite(n) ? n : undefined; };
// The draft rows into the full model entries both panes save: the id IS the catalog value, so a row
// with only an id stores; a row without an id is a half-typed row and waits.
const modelsBody = () => draft.models.filter((m) => m.id.trim()).map((m) => ({
  id: m.id.trim(),
  ...(m.label.trim() ? { label: m.label.trim() } : {}),
  capabilities: { vision: m.vision, websearch: m.web },
  ...(m.think ? {} : { thinking: false }),
  ...(num(m.ctx) !== undefined ? { contextWindow: num(m.ctx) } : {}),
  ...(num(m.soft) !== undefined || num(m.hard) !== undefined ? { reset: { ...(num(m.soft) !== undefined ? { softPercent: num(m.soft) } : {}), ...(num(m.hard) !== undefined ? { hardPercent: num(m.hard) } : {}) } } : {}),
  ...(num(m.pin) !== undefined || num(m.pout) !== undefined || num(m.pcache) !== undefined ? { pricing: { ...(num(m.pin) !== undefined ? { inputUsdPerMtok: num(m.pin) } : {}), ...(num(m.pout) !== undefined ? { outputUsdPerMtok: num(m.pout) } : {}), ...(num(m.pcache) !== undefined ? { cacheReadUsdPerMtok: num(m.pcache) } : {}) } } : {}),
}));
const bodyOf = () => ({
  name: draft.name, baseUrl: draft.baseUrl, apiKey: draft.apiKey, harness: draft.harness,
  models: modelsBody(),
  effortMap: Object.fromEntries(Object.entries(draft.effortMap).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
  // the server trims; empty text deletes the squads-store key (Reset: the key dies at save)
  contextPrompt: draft.contextPrompt ?? '',
});

// ---- the built-in Anthropic login pane (Q2 C): full stored-form parity ----
// The login is not a stored connection (key ''), so Identity stays read-only facts (without the
// Models row: the left list row counts them, Q4 A) and the endpoint block is read-only with a
// TEST CONNECTION that never runs; the models table and the effort map are the same editable blocks
// a stored connection has, saved into the server's login record.
// LOGIN doubles as the reserved pseudo-id the server parks the login's context prompt under in the
// squads store (src/agents/connections.ts LOGIN_ID): '@' can never collide with the c-<hex> ids.
const LOGIN = '@login'; // sentinel for the login row and its squads-store context prompt key
// The login record read into the same row shape a stored draft uses; no record = an empty models list.
const loginDraft = () => ({
  effortMap: { low: connList.login?.effortMap?.low ?? '', medium: connList.login?.effortMap?.medium ?? '', high: connList.login?.effortMap?.high ?? '' },
  models: arr(connList.login?.models).map((m) => draftRow(m, true)),
  // the context prompt lives in the squads store like any connection's, keyed by the reserved login id
  contextPrompt: squadsStore?.contextPrompts?.[LOGIN] ?? '',
});
// The full model entries, the same shape a stored connection saves; a server refusal of a REMOVE
// (the referrer guard, the last id) lands in the result line through the shared call() path.
const loginBodyOf = () => ({
  effortMap: Object.fromEntries(Object.entries(draft.effortMap).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
  models: modelsBody(),
  // the server trims; empty text deletes the squads-store key (Reset: the key dies at save)
  contextPrompt: draft.contextPrompt ?? '',
});
const mark = () => { dirty = true; syncSave(); };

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
  const n = arr(connList.login?.models).length; // Q4 A: the count comes from the login record, not a literal
  // the login row opens its own pane (Q52 B); it keeps the .login class for its muted list styling
  const loginRow = rich('Anthropic login', `Built in, ${n} model${n === 1 ? '' : 's'}`, 'Used by default', cfEditing === LOGIN ? LOGIN : null, () => pickRow(LOGIN), null);
  loginRow.classList.add('login');
  const rows = [loginRow];
  // the list reads alphabetically, the pinned login row above aside; the id tie-break keeps duplicate
  // names in one deterministic order across reloads
  for (const c of [...arr(connList.connections)].sort((a, b) =>
    String(a.name ?? '').localeCompare(String(b.name ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const users = usedBy(c.id);
    rows.push(rich(c.name, `${arr(c.models).length} model${arr(c.models).length === 1 ? '' : 's'}, ${HARNESS[c.harness] ?? c.harness}`,
      users.length ? `Used by ${users.join(', ')}` : 'Not used by any squad', cfEditing === c.id ? c.id : null, () => pickRow(c.id), c));
  }
  // Always active, also with a row picked: it is the row click of a virtual "new" row, so pickRow's
  // dirty ask guards the open form's unsaved edits the same way a row switch does.
  const add = h('button', 'cd-add', 'ADD CONNECTION');
  add.type = 'button';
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
  syncSave();
  results = null;
  testedAt = 0;
  probeSeq++; // any probe still in flight belongs to the row left: its answer must not paint this one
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
// The Context prompt section (Q28 B): the Squads System-prompt block (squads.js promptSection), the
// connection edition. The default is the empty prompt, so Reset clears the text and the key dies at the
// next SAVE; the head-row label names the field, so the caption does not repeat its words.
const ctxBlock = () => {
  const ta = Object.assign(document.createElement('textarea'), { value: draft.contextPrompt ?? '', rows: 6 });
  ta.maxLength = 4000;
  ta.setAttribute('aria-label', 'System prompt');
  const count = h('span', 'se-count');
  const reset = h('button', 'btn sm quiet', 'Reset to default');
  reset.type = 'button';
  const paint = () => {
    count.textContent = `${ta.value.length} / 4000`;
    count.classList.toggle('warn', ta.value.length >= 3600 && ta.value.length < 4000);
    count.classList.toggle('over', ta.value.length >= 4000);
    reset.hidden = ta.value === ''; // at the default (empty): nothing to reset
  };
  const set = (text) => { ta.value = text; draft.contextPrompt = text; paint(); };
  reset.onclick = () => { set(''); mark(); };
  ta.oninput = () => { draft.contextPrompt = ta.value; paint(); mark(); };
  paint();
  return h('div', 'se-prompt', h('div', 'se-phead', h('span', 'se-lm', 'System prompt'), reset), ta, count);
};
// One effort-map field row; empty value = the identity mapping. Shared by both panes.
const effIn = (k, ph) => {
  const i = inTxt(draft.effortMap[k], { ph, label: `${k} sends`, cls: 'se-w140' });
  i.oninput = () => { draft.effortMap[k] = i.value; mark(); };
  return rowOf(`${k[0].toUpperCase()}${k.slice(1)} sends`, i);
};
// A percent input with the "% of window" unit, its preset chips and the live token recount; the sync
// callback redraws the derived lines of its row. Shared by the stored model rows and the login model rows.
// `def` is the inherited default of an unset percent: it ghosts in the empty field and lights its own
// chip, so the row shows the effective percent and the selected preset also when the record carries none.
const pctInput = (val, label, chips, def, set, live, sync) => {
  const inp = inTxt(val, { ph: String(def), label, cls: 'cf-num' });
  inp.inputMode = 'numeric';
  const unit = h('span', 'cf-unit', inp, h('span', 'cf-un', '% of window'));
  inp.oninput = () => { set(inp.value); mark(); sync(); };
  const eff = () => num(inp.value) ?? def; // the effective percent: the field's own number or the inherited default
  const chipEls = [];
  for (const c of chips) {
    const chip = h('button', 'cf-chip', `${c}%`);
    chip.type = 'button';
    chip.onclick = () => { if (eff() === c) return; set(String(c)); inp.value = String(c); mark(); sync(); }; // a chip equal to the effective percent is a no-op, not a dirtying edit
    chipEls.push([chip, () => eff() === c]);
  }
  return { el: h('div', 'cf-pct', h('label', 'cf-l', label), unit, h('span', 'cf-chips', ...chipEls.map(([c]) => c)), live), chipEls };
};

// ---- the Models table shared by both panes (Q2 C): the live caption, the column header row, the
// one-line rows with their capability chips and Context limits expander, the Tested line and ADD
// MODEL ----
// `capWho` names the pane in the caption and the REMOVE confirm, `emptyWho` in the empty state;
// `onCount` hears every redraw (the stored form hides TEST CONNECTION while it has no rows, mockup
// F10 card 6; the login's button renders disabled, never hidden).
/**
 * @param {Element} host
 * @param {string} capWho
 * @param {string} emptyWho
 * @param {(n: number) => void} [onCount]
 */
const modelsBlock = (host, capWho, emptyWho, onCount = () => {}) => {
  const models = h('div', 'cf-models');
  const modelsCap = h('p', 'se-sec-c', ''); // the live caption of the Models section
  const cols = h('div', 'cf-cols',
    h('span', 'cf-l', 'Model id'), h('span', 'cf-l', 'Label'), h('span', 'cf-l c-r', 'Context'),
    h('span', 'cf-l c-r', 'In $/M'), h('span', 'cf-l c-r', 'Out $/M'), h('span', 'cf-l c-r', 'Cache $/M'), h('span'));
  const drawModels = () => {
    models.replaceChildren();
    const n = draft.models.length;
    modelsCap.textContent = `Ids ${capWho} serves. ${n} model${n === 1 ? '' : 's'}. An empty Label shows the id.`;
    cols.hidden = !n; // no models, no column header row (mockup F10)
    onCount(n);
    if (!n) models.append(h('p', 'cd-empty', `No models yet. ADD MODEL and enter an id ${emptyWho} serves.`));
    for (let i = 0; i < n; i++) models.append(modelRow(i));
    syncTested();
  };
  const modelRow = (i) => {
    const m = draft.models[i];
    const row = h('div', 'cf-model');
    const softOf = () => num(m.soft) ?? SOFT_DEF, hardOf = () => num(m.hard) ?? HARD_DEF; // unset percents run at the inherited defaults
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
    // the capability chips (Q1 A): fixed mini chips, lit = on, one click toggles, the tooltip names the
    // capability in full; the block is the card's second line, a Capabilities caption at the grid start
    // (the caption styling of the table headers, cf-l) followed by the chips, and the group wraps, so a
    // future chip folds onto the next line instead of spilling
    const cap = (key, name, title) => {
      const chip = h('button', `cf-chip${m[key] ? ' on' : ''}`, name);
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(!!m[key]));
      chip.title = title;
      chip.onclick = () => { m[key] = !m[key]; chip.classList.toggle('on', m[key]); chip.setAttribute('aria-pressed', String(!!m[key])); mark(); };
      return chip;
    };
    // cf-caps names the line for specs: the preset chip groups of the reset rows share .cf-chips
    const caps = h('div', 'cf-caps',
      h('span', 'cf-l', 'Capabilities:'),
      h('span', 'cf-chips',
        cap('vision', 'vision', 'vision: this model reads screenshots and photos'),
        cap('web', 'web', 'web: this model may use the WebSearch tool'),
        cap('think', 'think', 'thinking: this model reasons before answering; off sends thinking disabled to the gateway')));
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
      remove.onclick = () => { mark(); draft.models.splice(i, 1); drawModels(); };
      row.classList.add('cf-conf');
      row.replaceChildren(h('div', 'cf-confirm', `Remove ${m.id || 'this model'} from ${capWho}?`, h('span', 'cf-sp'), keep, remove));
    };

    // the fields fill the 7 tracks, the capabilities line rides below as the card's second line
    row.append(h('div', 'cf-grid', idIn, labIn, ctxIn, pinIn, poutIn, pcacheIn, del), caps);

    // the reset panel: percent inputs with the "% of window" unit, preset chips, the live token counts
    const pct = (val, label, chips, def, set, live) => pctInput(val, label, chips, def, set, live, sync);
    const softLive = h('span', 'cf-live'), hardLive = h('span', 'cf-live');
    const soft = pct(m.soft, 'Soft limit', SOFT_CHIPS, SOFT_DEF, (v) => (m.soft = v), softLive);
    const hard = pct(m.hard, 'Hard limit', HARD_CHIPS, HARD_DEF, (v) => (m.hard = v), hardLive);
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
  const testedEl = h('span', 'cf-tested');
  const syncTested = () => {
    const n = arr(results).length, ok = arr(results).filter((r) => r.ok).length;
    testedEl.textContent = n && testedAt ? `Tested ${fmtTs(testedAt)}, ${ok} of ${n} ok` : '';
  };

  const addModel = h('button', 'btn sm cf-add', 'ADD MODEL');
  addModel.type = 'button';
  addModel.onclick = () => { draft.models.push({ id: '', label: '', vision: false, web: false, think: true, ctx: '', soft: '', hard: '', pin: '', pout: '', pcache: '' }); drawModels(); mark(); };
  const mfoot = h('div', 'cf-mfoot', testedEl, h('span', 'cf-sp'), addModel);
  return { modelsCap, cols, models, mfoot, drawModels };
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
  const test = h('button', 'btn', 'TEST CONNECTION');
  test.type = 'button';
  const testRes = h('span', 'cf-tres');
  const testSay = () => { // the green inline answer next to the button (Q24 B): "OK: 2 models"
    const n = arr(results).length, ok = arr(results).filter((r) => r.ok).length;
    testRes.textContent = !n ? '' : ok === n ? `OK: ${n} model${n === 1 ? '' : 's'}` : `${ok} of ${n} ok`;
    testRes.className = `cf-tres${n ? (ok === n ? ' good' : ' part') : ''}`;
  };

  // ---- model rows ----
  const table = modelsBlock(host, 'this connection', 'your gateway', (n) => { test.hidden = !n; }); // nothing to test: no button either (mockup F10 card 6)

  // the effortMap rows: always visible; empty value = the identity mapping
  const effExample = h('p', 'cf-ex', "Example: an arbiter at medium effort sends 'high' to this connection. An empty field passes the effort word unchanged.");

  // the actions and the plain-message result line
  const result = h('p', 'cf-result');
  result.setAttribute('role', 'status');
  resultEl = result; // a reload rebuilds the form; the result line follows the live one

  // the footer: DELETE CONNECTION on the left, CANCEL and SAVE on the right (mockup F1)
  const save = h('button', 'btn', 'SAVE');
  save.type = 'button';
  cfSave = save;
  syncSave(); // clean on open: ghost and disabled until the first edit (the connstyle rule)
  const del = h('button', 'btn danger cf-del', 'DELETE CONNECTION');
  del.type = 'button';
  del.hidden = !stored;
  const cancel = h('button', 'btn', 'CANCEL');
  cancel.type = 'button';
  connFoot.querySelector('.dlg-left').replaceChildren(del);
  connFoot.querySelector('.dlg-right').replaceChildren(cancel, save);

  form.onsubmit = (ev) => {
    ev.preventDefault();
    busyClick(save, async () => {
      const c = await call(cfEditing ? '/api/connections/update' : '/api/connections/create', cfEditing ? { id: cfEditing, ...bodyOf() } : bodyOf());
      if (!c) return;
      dirty = false;
      syncSave();
      results = null;
      testedAt = 0;
      cfEditing = c.id;
      await Promise.all([loadConnections(), loadSquads()]); // the prompt key lives in the squads store
      say('Saved', 'good');
    });
  };
  save.onclick = () => form.requestSubmit();
  test.onclick = () => busyClick(test, async () => {
    const seq = ++probeSeq;
    results = null; // a second click visibly restarts: the stale per-row answers and the Tested line go
    testedAt = 0;
    table.drawModels();
    testSay(); // spinner-only pending: the slot clears with the stale answers, the button's turning glyph alone says the probe runs
    const t = await call('/api/connections/probe', { ...(cfEditing ? { id: cfEditing } : {}), ...bodyOf() });
    if (seq !== probeSeq) return; // the row switched under the probe: the stale answer is dropped
    if (!t) return testSay(); // the failure sits in the result line; the empty slot must not stay behind either
    results = arr(t.results);
    testedAt = Date.now();
    table.drawModels(); // the rows re-read `results`; the cache fields stay in the row tooltips
    testSay();
  });
  // the confirm runs before the busy state: the button behind the modal keeps its label while
  // the user deliberates, and busyClick guards only the actual delete POST once confirmed
  del.onclick = async () => {
    const c = arr(connList.connections).find((x) => x.id === cfEditing);
    if (!c) return;
    if (await choose('DELETE CONNECTION', '', `Delete "${c.name}"? Its key is removed from this computer.`, [{ value: 'ok', label: 'DELETE', danger: true }]) !== 'ok') return;
    busyClick(del, async () => { if (await call('/api/connections/delete', { id: c.id })) { closeConnForm(); await loadConnections(); } });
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
    sec('Models', table.modelsCap, true, table.cols, table.models, table.mfoot),
    sec('Effort map', 'Words this connection understands for each Jarvis effort.', false,
      effIn('low', 'low'), effIn('medium', 'medium'), effIn('high', 'high'), effExample),
    sec('Context prompt', 'Extra words appended for every agent on this connection.', false, ctxBlock()),
    result);
  host.replaceChildren(form);
  table.drawModels();
  testSay();
  requestAnimationFrame(syncUrl); // the input measures its overflow only once the form is in the document
}

function closeConnForm() { cfEditing = null; draft = null; dirty = false; results = null; testedAt = 0; cfSave = null; }

// ---- the login pane (Q2 C): the stored-connection form wholesale ----
// Identity keeps its read-only fact rows minus the Models row (the left list row counts them, Q4 A);
// the endpoint block stays read-only facts with a TEST CONNECTION that can never run here, drawn
// disabled with its one-line hint; the models table is the stored form's own; Settings keeps the
// effort map. SAVE posts the full model entries to /api/connections/login/update, the record keyed
// by the empty string, and a server refusal (the referrer guard, the last id) lands in the result
// line. A model id edited in place is a swap: squads still naming the old id get the #choice confirm
// first, then the body carries the swap and the server rewrites and re-lifts.
function renderLoginPane() {
  const host = $('connDetail');
  connFoot.hidden = false;
  const l = healthOf(undefined); // the login's outcomes sit under the '' key
  const dotCls = !l ? '' : l.ok ? 'ok' : l.kind === 'rate' || l.kind === 'slow' ? 'minor' : 'major';
  const head = h('div', 'lg-head', h('span', dotCls ? `hdot ${dotCls}` : 'hdot'), h('span', 'lg-name', 'Anthropic login'), h('span', 'chip', 'Built in'));
  const ro = (text) => h('span', 'cf-ro', text);
  const healthText = !l ? 'nothing ran through it yet' : `${l.ok ? 'ok' : l.kind ?? 'failed'}, last run ${fmtTs(l.at)}`;

  // the endpoint block: read-only facts plus a TEST CONNECTION that never runs (Q2 C): disabled,
  // never hidden, with the one-line hint why
  const test = h('button', 'btn', 'TEST CONNECTION');
  test.type = 'button';
  test.disabled = true;
  const testHint = h('span', 'cf-tres', 'No endpoint to test: the login runs when a session does.');

  const table = modelsBlock(host, 'the Anthropic login', 'the Anthropic login');

  // the actions and the plain-message result line, like the stored form
  const result = h('p', 'cf-result');
  result.setAttribute('role', 'status');
  resultEl = result;
  const save = h('button', 'btn', 'SAVE');
  save.type = 'button';
  cfSave = save;
  syncSave(); // clean on open: ghost and disabled until the first edit (the connstyle rule)
  const cancel = h('button', 'btn', 'CANCEL');
  cancel.type = 'button';
  connFoot.querySelector('.dlg-left').replaceChildren();
  connFoot.querySelector('.dlg-right').replaceChildren(cancel, save);
  save.onclick = () => busyClick(save, async () => {
    // A row whose id was edited renames the model in place. Squads still naming the old id are warned
    // first, the same #choice confirm the delete flows use: the server rewrites their references to the
    // new id and re-lifts the sessions running it.
    const swaps = draft.models.filter((m) => m.orig && m.orig !== m.id.trim() && m.id.trim()).map((m) => ({ from: m.orig, to: m.id.trim() }));
    const affected = swaps.map((s) => ({ ...s, refs: loginModelUsers(s.from) })).filter((s) => s.refs.length);
    if (affected.length && await choose('SWITCH MODEL',
      affected.map((s) => `${s.refs.length === 1 ? '1 squad uses' : `${s.refs.length} squads use`} model "${s.from}" of the Anthropic login:\n${s.refs.map((r) => `- ${r}`).join('\n')}\nRenamed to "${s.to}".`).join('\n\n'),
      'Saving rewrites those references and stops the sessions running the old id cleanly: each starts a fresh session on the new model, without its earlier conversation. Worktrees, task memory folders and the squad config survive.',
      [{ value: 'ok', label: 'SAVE AND RESTART', danger: true }]) !== 'ok') return;
    if (!await call('/api/connections/login/update', { ...loginBodyOf(), swaps })) return;
    dirty = false;
    syncSave();
    await Promise.all([loadConnections(), loadSquads()]); // the record and the prompt key (the squads store) re-read
    draft = loginDraft();
    say('Saved', 'good');
  });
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
      rowOf('Health', h('span', dotCls ? `hdot ${dotCls}` : 'hdot'), ro(healthText)),
      rowOf('Used by', ro('every squad that picks no connection'))),
    sec('Endpoint', 'Where to connect and the key.', false,
      rowOf('Base URL', ro('none: your own Claude CLI login')),
      rowOf('API key', ro('kept by the Claude CLI login')),
      h('div', 'se-row', h('span', 'se-l'), h('div', 'se-f', test, testHint))),
    sec('Models', table.modelsCap, true, table.cols, table.models, table.mfoot),
    sec('Settings', 'Words the Anthropic login understands for each Jarvis effort.', false,
      effIn('low', 'low'), effIn('medium', 'medium'), effIn('high', 'high'),
      h('p', 'cf-ex', "Example: an arbiter at medium effort sends 'high' under the login. An empty field passes the effort word unchanged.")),
    sec('Context prompt', 'Extra words appended for every agent on the Anthropic login.', false, ctxBlock()),
    result);
  host.replaceChildren(pane);
  table.drawModels();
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
