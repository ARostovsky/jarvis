import { $ } from './dom.js';

// Modal with a list of choices; resolves to the chosen value, or '' on cancel.
export function choose(title, text, question, choices) {
  $('choiceTitle').textContent = title;
  $('choiceText').textContent = text;
  $('choiceText').hidden = !text;
  $('choiceQuestion').textContent = question;
  $('choiceButtons').replaceChildren(...[...choices, { value: '', label: 'CANCEL' }].map((c) =>
    Object.assign(document.createElement('button'), { value: c.value, textContent: c.label, className: c.danger ? 'danger' : '' })));
  $('choice').returnValue = '';
  $('choice').showModal();
  return new Promise((r) => { $('choice').onclose = () => r($('choice').returnValue); });
}
