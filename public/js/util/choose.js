import { $ } from './dom.js';

// The resolver of the ask that owns the dialog now, cleared as its own close event resolves it.
// close() drops the open attribute at once but the spec queues the close event as a task, and a
// re-ask can land inside that window (the dialog is physically closed, so showModal reopens it):
// the re-ask hands the previous ask its answer from returnValue, and the stale close event then
// no-ops on the open check below instead of resolving the new ask as a cancel and orphaning the
// old one's promise.
let pending = null;

// Modal with a list of choices; resolves to the chosen value, or '' on cancel.
// opts.confirm:false turns the pri promotion off: a value picker has no confirm, the caller's own
// marker (a tick) is the only selection signal.
export function choose(title, text, question, choices, opts = {}) {
  if (pending && !$('choice').open) { const r = pending; pending = null; r($('choice').returnValue); }
  $('choiceTitle').textContent = title;
  $('choiceText').textContent = text;
  $('choiceText').hidden = !text;
  $('choiceQuestion').textContent = question;
  $('choice').classList.toggle('warn', choices.some((c) => c.danger)); // amber is the warning frame, not the default
  // The rightmost seat is the confirm: the caller's last plain choice, or its last choice when every one is
  // dangerous (a lone DELETE, which keeps the warn look). CANCEL leads the footer row, the rest keep the
  // caller's order.
  const rest = [...choices];
  const at = rest.findLastIndex((c) => !c.danger);
  const confirm = opts.confirm === false ? null : (at >= 0 ? rest.splice(at, 1)[0] : rest.pop()) ?? null;
  $('choiceButtons').replaceChildren(...[{ value: '', label: 'CANCEL' }, ...rest, confirm].filter(Boolean).map((c) =>
    Object.assign(document.createElement('button'), { value: c.value, textContent: c.label, className: c.danger ? 'btn warn' : c === confirm ? 'btn pri' : 'btn', title: c.title ?? '' })));
  $('choice').returnValue = '';
  $('choice').showModal(); // util/ cannot import the kit (layering): the dialog keeps the frame markup, dlgkit wires its cross
  return new Promise((r) => {
    pending = r;
    $('choice').onclose = () => {
      if ($('choice').open) return; // a newer ask reopened the dialog: this close event is stale
      pending = null;
      r($('choice').returnValue);
    };
  });
}
