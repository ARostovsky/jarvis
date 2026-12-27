import { h } from '../util/dom.js';
import { fmtTs } from '../util/time.js';

// The Crons panel: one read-only row per scheduled timer of this workspace (created with the
// cron_create tool). The server computes nextRun; no buttons, no actions here.
export const crons = {
  rank: 22,
  rowSel: 'li.cr',
  zoneRows: 6,
  summary(data) {
    const l = Array.isArray(data?.crons) ? data.crons : [];
    if (!l.length) return [{ n: 0, word: 'no crons', sev: 'n' }];
    const once = l.filter((c) => !c.recurring).length;
    return [{ n: l.length, word: l.length === 1 ? 'cron' : 'crons', sev: 'n' }, ...(once ? [{ n: once, word: 'once', sev: 'n' }] : [])];
  },
  render(el, data) {
    const l = Array.isArray(data?.crons) ? data.crons : [];
    if (!l.length) { el.append(h('div', 'pn-empty', 'No crons yet.')); return; }
    const ul = h('ul', 'pn-list');
    ul.setAttribute('aria-label', 'Crons');
    for (const c of l) {
      const li = h('li', 'cr');
      // One table row: the schedule, the description and the prompt each in their own cell (an
      // absent description leaves an empty cell, so the columns stay aligned; the text cells clip
      // verbatim, no JS truncation) and the next fire at the right end. The rest - the full prompt,
      // the agent, the last fire and the once flag - rides the title, the house hover pattern of
      // every clipped row text.
      const meta = [c.agent, `next ${fmtTs(c.nextRun)}`, c.lastFired ? `last ${fmtTs(c.lastFired)}` : null, c.recurring ? null : 'once'].filter(Boolean).join(' · ');
      li.title = `${c.description ? `${c.description}\n` : ''}${c.prompt}\n${meta}`;
      li.setAttribute('aria-label', `${c.cron} ${c.agent}: ${c.description || c.prompt}`);
      const next = `next ${fmtTs(c.nextRun)}`;
      const cells = [
        h('span', 'cr-sched', c.cron),
        h('span', 'cr-description', c.description || null),
        h('span', 'cr-prompt', c.prompt),
        h('span', 'cr-meta', next),
      ];
      // every cell clips to its track: the full text rides the cell's own title
      for (const [cell, text] of [[cells[0], c.cron], [cells[1], c.description || ''], [cells[2], c.prompt], [cells[3], next]]) {
        if (text) cell.title = text;
      }
      li.append(...cells);
      ul.append(li);
    }
    el.append(ul);
  },
};
