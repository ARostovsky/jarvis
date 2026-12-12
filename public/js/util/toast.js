import { $ } from './dom.js';

export function toast(text) {
  $('toastText').textContent = text;
  $('toast').classList.add('show');
}
// Error toasts stay until dismissed, so the text can be read and copied.
document.querySelectorAll('.dlg-x').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('toastClose').onclick = () => { document.activeElement?.blur(); $('toast').classList.remove('show'); };

// Brief non-blocking status (success); errors use toast().
export let noteTimer;
export function note(text) {
  const n = $('note');
  n.textContent = text;
  n.classList.add('show');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => n.classList.remove('show'), 2500);
}
