import { h } from '../util/dom.js';

export const checklist = {
  rank: 20,
  rowSel: '.ci',
  summary(data) {
    const it = Array.isArray(data?.items) ? data.items : [], open = it.filter((i) => i.kind !== 'done'), you = open.filter((i) => i.you).length;
    if (!open.length) return [it.length ? { n: it.length, word: it.length === 1 ? 'item' : 'items', sev: 'n' } : { n: 0, word: '0 items', sev: 'n' }]; // zero items still says its count: the chip text keeps the 0 (sumChips drops a count of 0)
    const parts = [{ n: open.length, word: 'open', sev: 'n' }];
    if (you) parts.unshift({ n: you, word: 'for you', sev: 'warn' });
    return parts;
  },
  collapsed: (data) => !(Array.isArray(data?.items) ? data.items : []).some((i) => i.kind !== 'done'),
  render(el, data) {
    const it = (Array.isArray(data?.items) ? data.items : []).map((i, n) => [i, n]).sort(([a, x], [b, y]) => (Number(a.kind === 'done') - Number(b.kind === 'done')) || Number(!!b.you && a.kind !== 'done') - Number(!!a.you && b.kind !== 'done') || x - y).map(([i]) => i);
    const ul = h('ul', 'pn-list');
    ul.setAttribute('aria-label', 'Open items');
    const MARK = { done: ['✓', 'done'], parked: ['~', 'parked'] };
    for (const i of it) {
      const [mk, word] = MARK[i.kind] ?? ['☐', 'open'], li = h('li', `ci st-${i.kind}`);
      const m = h('span', 'mk', mk); m.setAttribute('role', 'img'); m.setAttribute('aria-label', word);
      li.setAttribute('aria-label', `${i.text}${i.you ? ' (for you)' : ''}`);
      if (i.check) li.title = i.check;
      const t = h('span', 'txt', i.text); t.title = i.text; // the CSS cuts the line with an ellipsis, the title carries the full text on hover
      li.append(...[m, i.you && h('span', 'you', 'you'), t, i.reason && h('span', 'why', i.reason)].filter(Boolean));
      ul.append(li);
    }
    el.append(ul);
  },
};
