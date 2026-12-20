import { $ } from './dom.js';

export function toast(text) {
  $('toastText').textContent = text;
  $('toast').classList.add('show');
}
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

// The shared clipboard copy helper: the note confirms, the toast reports a failure.
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); note('Copied'); } catch { toast('copy failed'); }
}
