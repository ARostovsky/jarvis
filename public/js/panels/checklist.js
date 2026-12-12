import { h } from '../util/dom.js';

export const checklist = {
  rank: 20,
  summary(data) {
    const it = Array.isArray(data?.items) ? data.items : [], open = it.filter((i) => i.kind !== 'done'), you = open.filter((i) => i.you).length;
    return open.length ? `${open.length} open${you ? ` · ${you} for you` : ''}` : `all done (${it.length})`;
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
      li.append(...[m, i.you && h('span', 'you', 'you'), h('span', 'txt', i.text), i.reason && h('span', 'why', i.reason)].filter(Boolean));
      ul.append(li);
    }
    el.append(ul);
  },
};
