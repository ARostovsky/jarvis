import { $ } from './dom.js';

// Modal with a list of choices; resolves to the chosen value, or '' on cancel.
export function choose(title, text, question, choices) {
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
  const confirm = (at >= 0 ? rest.splice(at, 1)[0] : rest.pop()) ?? null;
  $('choiceButtons').replaceChildren(...[{ value: '', label: 'CANCEL' }, ...rest, confirm].filter(Boolean).map((c) =>
    Object.assign(document.createElement('button'), { value: c.value, textContent: c.label, className: c.danger ? 'btn warn' : c === confirm ? 'btn pri' : 'btn', title: c.title ?? '' })));
  $('choice').returnValue = '';
  $('choice').showModal(); // util/ cannot import the kit (layering): the dialog keeps the frame markup, dlgkit wires its cross
  return new Promise((r) => { $('choice').onclose = () => r($('choice').returnValue); });
}
