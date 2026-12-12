import { $, saveJson } from './util/dom.js';
import { ARBITER, nameOf, selected, voiceAutosend, voiceMaxS } from './state.js';
import { WS } from './tabs.js';
import { draftKey, drafts, select, setDraft } from './select.js';
import { parentOf } from './views.js';
import { post } from './api.js';
import { toast } from './util/toast.js';

// ---- voice input: the server records the default microphone (pw-record) between POST /voice/start and /voice/stop, transcribes it and the text is sent at once to the agent selected at press time (JARVIS_VOICE_AUTOSEND=0: text at the caret instead, never sent). The browser never touches the microphone. ----
// The button is hidden unless the server reports voice.
let rec = null; // {starting: true, cancelled?} while /voice/start is in flight, then {id, key, to, timer, poll, busy}
const MIC_TAP_MS = 400, MIC_AWAY_PX = 60; // a release sooner than MIC_TAP_MS after the press is a tap (cancel); a pointer further than MIC_AWAY_PX from the button is in the cancel state
function micIdle() { $('mic').className = ''; $('mic').style.removeProperty('--lvl'); $('direct').classList.remove('vbar'); }
// The strip that replaces SEND while recording or transcribing.
function micPaint() {
  const r = rec, away = !!(r && !r.starting && !r.busy && held?.away), bar = $('recbar');
  $('mic').classList.toggle('away', away);
  $('direct').classList.toggle('vbar', !!r && !r.starting);
  bar.className = r?.busy ? 'wait' : away ? 'away' : '';
  const bit = (t, h) => { bar.replaceChildren(Object.assign(document.createElement('b'), { textContent: t }), ' ', Object.assign(document.createElement('span'), { textContent: h })); };
  if (r?.busy) bit(r.discard ? 'discarding…' : 'transcribing…', r.discard ? '' : 'Esc discards');
  else if (r && !r.starting) { const s = Math.floor((Date.now() - r.t0) / 1000); bit(`${away ? '✕' : '●'} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, away ? 'release cancels' : 'release sends'); }
}
const micCall = async (path, body = {}) => { // the server answers 409 to a second start, 500 when pw-record is missing or silent
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text()) || r.status);
  return r;
};
const micDrop = (r) => { clearTimeout(r.timer); clearTimeout(r.poll); clearInterval(r.clock); };
function micCancel() {
  const r = rec; if (!r || r.busy) return; // while it transcribes the text is on its way: Esc and blur leave it alone
  if (r.starting) return void (r.cancelled = true); // micStart cancels the recording when /voice/start returns; rec stays set until then, so a new press cannot hit a 409
  rec = null; micIdle(); micDrop(r);
  micCall('/voice/cancel', { id: r.id }).catch(() => {});
}
async function micStart() {
  if (!WS || !selected || rec) return;
  const key = draftKey(), to = { ws: WS, id: selected }, me = rec = { starting: true }; // set before the await: a second start or Esc while the recorder opens sees it
  let id;
  try { ({ id } = await (await micCall('/voice/start')).json()); }
  catch (e) { rec = null; return me.cancelled || toast(`Microphone unavailable: ${e.message}`); }
  if (me.cancelled) { rec = null; return void micCall('/voice/cancel', { id }).catch(() => {}); } // released or cancelled while it started
  const r = rec = { id, key, to, busy: false, t0: Date.now(), clock: setInterval(() => micPaint(), 250), timer: setTimeout(() => { held = null; micFinish(); }, voiceMaxS * 1000) };
  let fails = 0;
  const tick = async () => { // the meter, and the keep-alive: the server drops a recording nobody polls. One request at a time.
    let j;
    try { j = await (await micCall('/voice/level', { id })).json(); fails = 0; } catch { j = ++fails >= 3 ? { recording: false } : undefined; }
    if (rec !== r || r.busy) return;
    if (j && !j.recording) { // the server ended it (lease, restart, another tab): do not stay red
      held = null; rec = null; micIdle(); micDrop(r);
      return toast('Recording stopped');
    }
    if (j) $('mic').style.setProperty('--lvl', j.level);
    r.poll = setTimeout(tick, 100);
  };
  r.poll = setTimeout(tick, 100);
  $('mic').className = 'rec'; micPaint();
}
async function micFinish() {
  const r = rec; if (!r || r.starting || r.busy) return;
  micDrop(r);
  r.busy = true;
  $('mic').className = 'busy'; micPaint();
  const draft = (r.key === draftKey() ? $('dinput').value : drafts[r.key] ?? '').trim(); // what stood in the box when recording stopped: it goes ahead of the transcript, text typed later does not
  try {
    const { text } = await (await micCall('/voice/stop', { id: r.id })).json();
    if (r.discard) return; // Esc while it transcribed: the sidecar finished, the text is dropped
    if (!text.trim()) toast('No speech recognized');
    else if (voiceAutosend) { // the agent selected at press time, draft first; the draft stays untouched unless the message could not be sent
      if (guarded(r.to)) { toast('Agent is guarded: double-click its input to unlock, then talk'); micInsert(r.key, text.trim()); }
      else if (!await post('/send', { ...r.to, text: draft ? `${draft}\n\n${text.trim()}` : text.trim() })) micInsert(r.key, text.trim());
      else if (draft) { // sent with the transcript: clear the box like a normal send, minus any text typed after it
        if (r.key !== draftKey()) { if (drafts[r.key]?.trim() === draft) { delete drafts[r.key]; saveJson('jarvis.drafts', drafts); } }
        else if ($('dinput').value.trimStart().startsWith(draft)) { $('dinput').value = $('dinput').value.trimStart().slice(draft.length).trimStart(); $('dinput').oninput(); setDraft(); } // keep only what was typed after the sent draft
      }
    }
    else micInsert(r.key, text.trim());
  } catch (e) { if (!r.discard) toast(`voice failed: ${e.message}`); }
  finally { if (rec === r) { rec = null; micIdle(); } }
}
function micInsert(key, text) {
  const t = $('dinput');
  if (key !== draftKey()) { drafts[key] = drafts[key] ? `${drafts[key]} ${text}` : text; return saveJson('jarvis.drafts', drafts); } // the user moved on: the text joins that draft
  const v = t.value, a = t.selectionStart ?? v.length, b = t.selectionEnd ?? v.length;
  const pre = v.slice(0, a), ins = (pre && !/\s$/.test(pre) ? ' ' : '') + text + (v.slice(b) && !/^\s/.test(v.slice(b)) ? ' ' : '');
  t.value = pre + ins + v.slice(b);
  t.selectionStart = t.selectionEnd = pre.length + ins.length;
  t.oninput(); setDraft(); t.focus();
}
// Push-to-talk: `held` is the input that started the recording ({codes} for keys, {ptr} for the pointer); its release stops it.
export let held = null, pressAt = 0, unlocked = null; // unlocked: `ws/id` of the agent whose guard the double-click lifted (select() clears it)
const guarded = (to) => to.id !== ARBITER && unlocked !== `${to.ws}/${to.id}`; // same rule as the readOnly input: only Jarvis takes user messages without the double-click
function micPress(h) {
  if (rec || held || !WS) return;
  if (!selected) select(ARBITER);
  if (guarded({ ws: WS, id: selected })) return toast(`Works for ${nameOf(parentOf(selected)) ?? parentOf(selected)}: double-click the input to unlock, then talk`);
  held = h; pressAt = performance.now(); micStart();
}
function micRelease() {
  if (!held) return; const away = held.away; held = null;
  if (!rec || rec.busy) return; // nothing running, or already transcribing
  if (away) micCancel(); // released while dragged away from the button
  else if (performance.now() - pressAt < MIC_TAP_MS) { micCancel(); toast('Hold to talk'); } // a tap: no request, no error
  else if (rec.starting) micCancel(); // released before the recorder opened
  else micFinish();
}
const mic = $('mic');
mic.onpointerdown = (e) => {
  if (e.button !== 0 || rec || held) return;
  e.preventDefault(); mic.setPointerCapture(e.pointerId); micPress({ ptr: e.pointerId });
};
mic.onpointerup = mic.onpointercancel = mic.onlostpointercapture = (e) => { if (held?.ptr === e.pointerId) micRelease(); };
mic.onpointermove = (e) => { // pointer capture keeps these coming outside the button; pointerleave would not
  if (held?.ptr !== e.pointerId) return;
  const b = mic.getBoundingClientRect(), away = Math.hypot(Math.max(b.left - e.clientX, 0, e.clientX - b.right), Math.max(b.top - e.clientY, 0, e.clientY - b.bottom)) > MIC_AWAY_PX;
  if (away !== !!held.away) { held.away = away; micPaint(); }
};
mic.oncontextmenu = (e) => e.preventDefault();
// Autosend sends at once, so losing the window cancels instead of sending a partial clip.
addEventListener('blur', () => { if (!voiceAutosend) return micRelease(); if (held) { held = null; micCancel(); } });
// Capture phase: runs before the document handler, so Escape cancels a recording instead of closing the panel.
addEventListener('keydown', (e) => {
  if (held?.mod && !e[held.mod]) micRelease(); // the modifier went up without a keyup reaching us (IME, focus change)
  if (document.querySelector('dialog[open]')) return; // a dialog owns the keys: Esc closes it, Alt+V does nothing
  if (e.key === 'Escape' && rec) { e.stopImmediatePropagation(); held = null; if (rec.busy) { rec.discard = true; micPaint(); } else micCancel(); }
  else if (mic.hidden) return;
  else {
    const alt = e.altKey && e.code === 'KeyV' && !e.ctrlKey && !e.metaKey, ctrl = e.ctrlKey && e.code === 'Space' && e.target === $('dinput');
    if (!alt && !ctrl) return;
    e.preventDefault();
    if (!e.repeat) micPress({ mod: alt ? 'altKey' : 'ctrlKey', codes: alt ? ['KeyV', 'AltLeft', 'AltRight'] : ['Space', 'ControlLeft', 'ControlRight'] });
  }
}, true);
addEventListener('keyup', (e) => { if (held?.codes?.includes(e.code) || (held?.mod && !e[held.mod])) micRelease(); }, true);
export const setUnlocked = (v) => (unlocked = v);
