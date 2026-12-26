import { atBottom, renderMd } from './markdown.js';
import { agents, ARBITER, curPos, parentOf, replaying, selected, who, WS } from './state.js';
import { kTok } from './title.js';
import { $, short } from './util/dom.js';
import { fmtTs, fmtTook } from './util/time.js';
import { toast } from './util/toast.js';

// `cost` is shown as a separate part of the line so the cost filter can hide just that. The wall time of a tool call is its own `dur` span the same way.
// `extra` carries what a capped line needs to unfold: `ref` (the report fetch anchor) or `full` (the whole local text), and `notes`, the finish text's own
// lines past its header (the gate and server notes), which the unfold grows below the fetched report body.
function log(id, cls, text, cost, at, toolUseId, extra) {
  const a = agents.get(id);
  if (!a) return;
  if (!a.loaded) { if (!replaying) a.log.push({ cls, text, cost, at, toolUseId, pos: curPos, ...extra }); return; } // the fetch has not answered yet; lines that arrive live meanwhile wait for it
  if (a.pos !== undefined && curPos <= a.pos) return; // the fetched log already holds it (a loaded log answered after this event was sent)
  a.log.push({ cls, text, cost, at, toolUseId, pos: curPos, ...extra }); // `pos` lets a full fetch merge with lines that arrived live meanwhile
  if (selected === id && !replaying) appendLog(cls, text, cost, at, toolUseId, a.durs, extra); // a replay is shown by `showLog` at `ready`
}
// The log lines [agent, cls, text, cost, toolUseId, extra] an event adds. `statusOf(id)` is the agent's status at that point of the log.
// `pos` is the event's own log position (the stream's `curPos`, the fetch answer's `positions[i]`): the anchor a finish line's unfold fetches from.
function logLines(e, statusOf, pos) {
  switch (e.type) {
    case 'text': return [[e.agentId, e.pn ? 'pn' : '', e.text]]; // pn: the autoscale pool lines, the class the Pipeline notices filter hides
    case 'tool': return [[e.agentId, 'tool', `→ ${e.name} ${JSON.stringify(e.input)}`, undefined, e.toolUseId]]; // no cut: the full text is the point
    case 'routed': {
      // Messages from the user or from the agent's own parent are its inputs; from anyone else, reports.
      const input = e.from === 'user' || e.from === parentOf(e.to);
      // A finish line renders its header alone: one line, whatever notes the finish text carries after the head
      // (the gate and server notes never become their own chat lines, the unfold grows them below the body); the
      // fetch anchor and the notes ride in `extra`. A cut outgoing line keeps the whole local text (`short()` is a
      // display cut only).
      const head = e.finish ? e.text.split('\n')[0] : e.text;
      const notes = e.finish ? e.text.slice(head.length).replace(/^\n+/, '') : '';
      const flat = e.text.replace(/\s+/g, ' ');
      const cut = flat.length > 300;
      // The capped outgoing line shows the first sentence only: up to and including the first . ! or ? that ends
      // a word. No boundary, or a sentence past the 300-char cap, falls back to the plain cut.
      const sent = flat.match(/^[^.!?]*[.!?](?=\s|$)/)?.[0];
      const shown = cut && sent && sent.length <= 300 ? sent : short(flat, 300);
      return [
        [e.to, input ? 'user' : 'report', `⇐ ${who(e.from)}: ${head}`, undefined, undefined, e.finish ? { ref: { from: e.from, pos }, notes } : undefined],
        ...(e.from !== 'user' ? [[e.from, 'outgoing', `⇒ ${who(e.to)}: ${shown}`, undefined, undefined, cut ? { full: e.text } : undefined]] : []),
      ];
    }
    case 'board': {
      const to = e.to.includes('all') ? [...agents.keys()].filter((id) => id !== e.from) : e.to;
      return [[e.from, 'note', `✎ board #${e.n} → ${e.to.map(who).join(', ')}: ${e.text}`], ...to.map((id) => [id, 'note', `✎ board #${e.n} from ${who(e.from)}: ${e.text}`])];
    }
    case 'intercom': return [[ARBITER, 'note', `✉ from ${e.fromName}: ${e.text}`]];
    case 'result': { // an error result's text says why (error: <subtype>). The status error may come after the result (the server sets it once the git work of the turn end is done), so `failed` decides; logs from before `failed` existed hold the status error before the result
      const st = statusOf(e.agentId);
      return [[e.agentId, 'result', st === 'stopped' ? '■ stopped' : st === 'error' || e.failed ? `■ ${e.text}` : '■ done', ` · $${e.costUsd.toFixed(3)}`]];
    }
    case 'compacted': return [[e.agentId, 'result', e.trigger === 'reset' ? `⇣ context reset at ${kTok(e.pre)}` : `⇣ ${e.trigger === 'auto' ? 'auto-' : ''}compacted ${kTok(e.pre)}${e.post ? ` → ${kTok(e.post)}` : ''}`]];
  }
  return [];
}
export const logEvent = (e) => logLines(e, (id) => agents.get(id)?.agent.status, curPos).forEach(([id, cls, text, cost, toolUseId, extra]) => log(id, cls, text, cost, e.at, toolUseId, extra));
// tool_done re-labels the line of its tool call in place: strictly one line per call, folded by toolUseId (never by position: agents interleave), no new log node.
// A done whose line was never rendered (the UI joined mid-session) finds no entry and is dropped; a call without a done reads (in progress) until its done arrives, (interrupted) when the server marks one that will never come.
export function toolDone(e) {
  const a = agents.get(e.agentId);
  if (!a) return;
  a.durs.set(e.toolUseId, e.ms == null ? ' · (interrupted)' : ` · ${fmtTook(e.ms)}`);
  if (selected === e.agentId && !replaying) {
    const dur = $('log').querySelector(`.tool[data-tool="${CSS.escape(e.toolUseId)}"] .dur`);
    if (dur) dur.textContent = a.durs.get(e.toolUseId); // absent: the line is not on screen (another agent, outside the built tail); a later render reads `durs`
  }
}
// The log of an agent is fetched when it is opened: first a bounded tail (the last LOG_FETCH line events plus what
// interleaves, `more` saying older ones exist on the server), and only "earlier lines" fetches the whole log, so a
// switch never transfers a history of months. The fetch sends the log position the entry already holds (a snapshot
// rebuild makes a new entry without one: 0, the whole log). Lines that came live meanwhile and are not in the answer
// stay around it: below the answer's window start in front of it, past its end behind it, whatever of the stream and
// the fetch was first.
const LOG_FETCH = 600; // line events of the first fetch: covers the built LOG_TAIL with margin, so the same last lines render as from the whole log
const fetchLog = (id, pos, tail) => fetch(`/api/agent-log?ws=${encodeURIComponent(WS)}&id=${encodeURIComponent(id)}&pos=${pos}${tail ? `&tail=${tail}` : ''}`).then((r) => { if (!r.ok) throw new Error(`log ${r.status}`); return r.json(); });
const linesOf = (id, events, positions) => {
  let st;
  const lines = [];
  events.forEach((e, i) => { if (e.type === 'status') st = e.status; else if (e.type === 'tool_done') toolDone(e); else for (const [to, cls, text, cost, toolUseId, extra] of logLines(e, () => st, positions?.[i])) if (to === id) lines.push({ cls, text, cost, at: e.at, toolUseId, ...extra }); });
  return lines;
};
const applyLog = (a, id, answer) => {
  const kept = a.log.filter((l) => l.pos < answer.start || l.pos > answer.pos); // the queued lines the answer does not hold: below its window's start (a burst can push past a 600-line tail) or raced past its end
  a.log = [...kept.filter((l) => l.pos < answer.start), ...linesOf(id, answer.events, answer.positions), ...kept.filter((l) => l.pos > answer.pos)]; // position order: the queue arrived in order, so each part is sorted already
  a.pos = answer.pos;
  return !!answer.more;
};
function loadLog(id) {
  const a = agents.get(id), ws = WS;
  if (!a || a.loaded) return Promise.resolve();
  return (a.loading ??= fetchLog(id, a.pos ?? 0, LOG_FETCH).then((answer) => {
    if (WS !== ws) return;
    if (agents.get(id) !== a) return loadLog(id); // the stream reconnected meanwhile: the entry is a new one
    a.earlier = applyLog(a, id, answer); // true: older events exist on the server, "earlier lines" fetches them
    a.loaded = true;
  }).finally(() => { a.loading = null; }));
}
// The whole log of an agent whose first fetch was a tail: fetched once, when "earlier lines" is clicked.
function loadFull(id) {
  const a = agents.get(id);
  if (!a?.earlier) return Promise.resolve();
  return (a.fulling ??= fetchLog(id, 0).then((answer) => { if (agents.get(id) === a) (applyLog(a, id, answer), (a.earlier = false)); }).finally(() => { a.fulling = null; }));
}
// The unfold affordance of a capped line. The click grows the full text right below the line as a bordered block
// of rendered markdown (the body capped with its inner scrollbar), and the affordance itself turns into the fold
// link at the same inline place it already sat - immediately after the capped line - so the toggle never moves
// under the pointer; a second click collapses the block back. A finish line fetches its report through
// /api/report-text anchored at the line's own log position and grows the fetched body with the line's own notes
// below it (the gate and server notes the finish text carries past its header); a cut outgoing line already
// holds the whole text locally. The block trims trailing blank lines and spaces for display only; the stored
// text never changes. A rebuilt log (agent switch, earlier lines) folds every line again: an open block is a
// view state, not stored data.
function unfold(line, extra) {
  const aff = document.createElement('span');
  aff.className = 'unf';
  let block = null; // the grown block of the open state; null while folded
  const grow = (text) => {
    block = document.createElement('div');
    block.className = `unfold ${line.className}`; // the line's own class: the VIEW filters hide the block with its line
    const body = Object.assign(document.createElement('div'), { className: 'ubody' });
    body.append(...renderMd(String(text).trimEnd()));
    block.append(body);
    line.after(block);
    aff.textContent = 'fold ▴';
  };
  aff.onclick = () => {
    if (block) { block.remove(); block = null; aff.textContent = 'unfold full text ▾'; return; }
    if (extra.full) return grow(extra.full);
    if (aff.dataset.busy) return; // the fetch is in flight: no second click grows a second block
    aff.dataset.busy = '1';
    fetch(`/api/report-text?ws=${encodeURIComponent(WS)}&from=${encodeURIComponent(extra.ref.from)}&pos=${extra.ref.pos}`)
      .then((r) => { if (!r.ok) throw new Error(`report ${r.status}`); return r.json(); })
      .then((a) => { delete aff.dataset.busy; grow([String(a.text ?? '').trimEnd(), extra.notes].filter(Boolean).join('\n')); })
      .catch(() => { delete aff.dataset.busy; toast('unfold failed: the report text is not reachable'); });
  };
  aff.textContent = 'unfold full text ▾';
  return aff;
}
function logLine(cls, text, cost, at, toolUseId, durs, extra) {
  const d = document.createElement('div');
  d.className = cls;
  if (Number.isFinite(at) && at > 0) d.dataset.ts = fmtTs(at); // events from before `at` existed (or with junk) show nothing
  if (cls === 'tool' || cls === 'meta') d.textContent = text; else d.append(...renderMd(text));
  if (cost) d.append(Object.assign(document.createElement('span'), { className: 'cost', textContent: cost }));
  if (toolUseId) {
    d.dataset.tool = toolUseId;
    d.append(Object.assign(document.createElement('span'), { className: 'dur', textContent: durs?.get(toolUseId) ?? ' · (in progress)' })); // old logs without toolUseId render no label, like a missing `at`
  }
  if (extra?.ref || extra?.full) d.append(unfold(d, extra));
  return d;
}
// Builds the log of the selected agent, fetching it first when the snapshot did not carry it. Also run at `ready`, because a reconnect replaces the agent entries.
export function showLog(id) {
  const a = agents.get(id);
  if (!a) return;
  fillLog(a);
  if (!a.loaded) loadLog(id).then(() => { const cur = agents.get(id); if (selected === id && cur?.loaded) { fillLog(cur); $('log').scrollTop = $('log').scrollHeight; } }, () => { if (selected === id) $('log').append(logLine('meta', 'could not load the log: select the agent again')); });
}
// One append and one scroll: following the bottom per line forced a layout per line. Only the last LOG_TAIL lines are built until "earlier lines" is clicked: a log of thousands of lines took seconds to lay out.
const LOG_TAIL = 300;
function fillLog(a, all = false) {
  const lines = a.loaded ? a.log : [], skip = all ? 0 : Math.max(0, lines.length - LOG_TAIL);
  const more = skip && Object.assign(logLine('meta', a.earlier ? '▲ earlier lines' : `▲ ${skip} earlier lines`), { onclick: () => {
    const go = () => { const cur = agents.get(a.agent.id); if (cur === a) { fillLog(cur, true); $('log').scrollTop = 0; } }; // a reconnect replaces the entry mid-flight: never render the stale one
    a.earlier ? loadFull(a.agent.id).then(go).catch(() => {}) : go(); // a failed full fetch keeps the row: the click can be repeated
  } });
  const head = $('taskhead'); // the task and cwd, collapsed like the step system prompt above it
  head.hidden = !(a.agent.task || a.agent.cwd);
  head.querySelector('summary').textContent = a.agent.task && a.agent.cwd ? 'task + cwd' : a.agent.cwd ? 'cwd' : 'task';
  head.querySelector('pre').textContent = [a.agent.task && `task: ${a.agent.task}`, a.agent.cwd && `cwd: ${a.agent.cwd}`].filter(Boolean).join('\n');
  $('log').replaceChildren(...[more, ...(a.loaded ? lines.slice(skip).map((l) => logLine(l.cls, l.text, l.cost, l.at, l.toolUseId, a.durs, l)) : [logLine('meta', 'loading the log…')])].filter(Boolean));
  if (more) more.classList.add('more');
}
export function appendLog(cls, text, cost, at, toolUseId, durs, extra) {
  const box = $('log');
  const stick = atBottom(box);
  box.appendChild(logLine(cls, text, cost, at, toolUseId, durs, extra));
  if (stick) box.scrollTop = box.scrollHeight;
}
// A panel above the log can still change height after `select` scrolled (panels redraw on the next tick): keep the bottom when the log was at the bottom before the resize, leave a log the user scrolled up alone. Judged against the old height: a scroll event arrives after the resize and would already see a gap.
{
  const box = $('log');
  let h = box.clientHeight;
  new ResizeObserver(() => { if (box.scrollHeight - box.scrollTop - h < 40) box.scrollTop = box.scrollHeight; h = box.clientHeight; }).observe(box);
}
