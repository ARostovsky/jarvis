import { $ } from './dom.js';

// Modal with a list of choices; resolves to the chosen value, or '' on cancel.
export function choose(title, text, question, choices) {
  $('choiceTitle').textContent = title;
  $('choiceText').textContent = text;
  $('choiceText').hidden = !text;
  $('choiceQuestion').textContent = question;
  $('choice').classList.toggle('warn', choices.some((c) => c.danger)); // amber is the warning frame, not the default
  $('choiceButtons').replaceChildren(...[...choices, { value: '', label: 'CANCEL' }].map((c) =>
    Object.assign(document.createElement('button'), { value: c.value, textContent: c.label, className: c.danger ? 'btn warn' : 'btn', title: c.title ?? '' })));
  $('choice').returnValue = '';
  $('choice').showModal(); // util/ cannot import the kit (layering): the dialog keeps the frame markup, dlgkit wires its cross
  return new Promise((r) => { $('choice').onclose = () => r($('choice').returnValue); });
}
