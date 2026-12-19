import { post } from './api.js';
import { $ } from './util/dom.js';

export function showAsk(e) {
  if (document.querySelector(`[data-req="${CSS.escape(e.reqId)}"]`)) return;
  const card = document.createElement('div');
  card.className = 'ask';
  card.dataset.req = e.reqId;
  if (e.tool === 'AskUserQuestion' && Array.isArray(e.input?.questions)) return showQuestions(e, card);
  const title = document.createElement('div');
  title.textContent = `${e.agentId} wants ${e.tool}`;
  const pre = document.createElement('pre');
  pre.textContent = JSON.stringify(e.input, null, 2);
  const yes = Object.assign(document.createElement('button'), { textContent: 'ALLOW', onclick: () => post('/api/answer', { reqId: e.reqId, allow: true }) });
  const no = Object.assign(document.createElement('button'), { className: 'deny', textContent: 'DENY', onclick: () => post('/api/answer', { reqId: e.reqId, allow: false }) });
  card.append(title, pre, yes, no);
  $('asks').append(card);
}

// AskUserQuestion: pick options (or type an answer), sent back as input.answers keyed by question text.
function showQuestions(e, card) {
  const title = document.createElement('div');
  title.textContent = `${e.agentId} asks`;
  card.append(title);
  const send = Object.assign(document.createElement('button'), { textContent: 'ANSWER', disabled: true });
  const reads = e.input.questions.map((q) => {
    const box = document.createElement('div');
    box.className = 'q';
    const chip = Object.assign(document.createElement('span'), { className: 'chip', textContent: q.header || '' });
    box.append(chip, document.createTextNode(q.question));
    const opts = document.createElement('div');
    opts.className = 'opts';
    const picked = new Set();
    const unpick = (keep) => { for (const x of opts.querySelectorAll('button.on')) if (x !== keep) { x.classList.remove('on'); x.querySelector('pre')?.setAttribute('hidden', ''); } };
    for (const o of q.options || []) {
      const b = document.createElement('button');
      b.append(o.label);
      if (o.description) b.append(Object.assign(document.createElement('small'), { textContent: o.description }));
      const pre = o.preview ? Object.assign(document.createElement('pre'), { textContent: o.preview, hidden: true }) : null;
      if (pre) b.append(pre);
      b.onclick = () => {
        if (!q.multiSelect) { unpick(b); picked.clear(); }
        const on = b.classList.toggle('on');
        if (pre) pre.hidden = !on;
        on ? picked.add(o.label) : picked.delete(o.label);
        if (on && !q.multiSelect) other.value = '';
        check();
      };
      opts.append(b);
    }
    const other = Object.assign(document.createElement('input'), { placeholder: 'Other…' });
    other.oninput = () => {
      if (!q.multiSelect && other.value) { picked.clear(); unpick(); }
      check();
    };
    const notes = Object.assign(document.createElement('input'), { placeholder: 'Notes for the agent (optional)…' });
    box.append(opts, other, notes);
    card.append(box);
    return () => {
      const preview = (q.options || []).filter((o) => picked.has(o.label) && o.preview).map((o) => o.preview).join('\n\n');
      const note = Object.fromEntries([['preview', preview], ['notes', notes.value.trim()]].filter(([, v]) => v));
      return { q: q.question, answer: [...picked, other.value.trim()].filter(Boolean).join(', '), note };
    };
  });
  const check = () => { send.disabled = !reads.every((r) => r().answer); };
  send.onclick = () => {
    const all = reads.map((r) => r());
    post('/api/answer', { reqId: e.reqId, allow: true, answers: Object.fromEntries(all.map((r) => [r.q, r.answer])), annotations: Object.fromEntries(all.filter((r) => Object.keys(r.note).length).map((r) => [r.q, r.note])) });
  };
  const no = Object.assign(document.createElement('button'), { className: 'deny', textContent: 'SKIP', onclick: () => post('/api/answer', { reqId: e.reqId, allow: false }) });
  card.append(send, no);
  $('asks').append(card);
}
