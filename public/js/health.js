import { postJson } from './api.js';
import { WS } from './state.js';
import { squadOf, arbiterConn, connName } from './squads.js';
import { $, h } from './util/dom.js';
import { fmtAgo, fmtMoment, fmtTook } from './util/time.js';

// The health dot of the status bar: the outcome of recent real runs through the connection of the open
// workspace's squad (plan 3.9). Gray = nothing ran through it yet, green = ok, yellow = slow or rate
// limited, red = auth, network or server error. An explicit click runs POST /api/connections/probe {ws}.
// Hover opens the F8 popover: the current state on top, the legend of every dot state below. The popover
// is a pure tooltip: pointer-events none, so the dot click below it always reaches the dot.
let outcomes = {}; // connection key -> { ok, kind?, at, latencyMs }
let probing = false;

const keyOf = (c) => (c ? `${c.id}|${c.baseUrl}` : '');
// The level word of one outcome for the tooltip; the dot colors come from the same map.
const KIND = { ok: 'ok', slow: 'slow', rate: 'rate limited', auth: 'auth error', network: 'network error', server: 'server error' };
export const healthOf = (c) => outcomes[keyOf(c)];

// The swatch class of a state: '' = gray, the rest mirror the dot classes of #health itself.
const swatchOf = (l) => (probing ? 'probe' : !l ? '' : l.ok ? 'ok' : l.kind === 'rate' || l.kind === 'slow' ? 'minor' : 'major');
const swatch = (cls) => h('i', cls ? `hdot ${cls}` : 'hdot');

new EventSource('/api/health').onmessage = (m) => {
  outcomes = JSON.parse(m.data).outcomes ?? {};
  paint();
};

const dot = $('health');
const wrap = h('span', 'hwrap');
dot.replaceWith(wrap);
wrap.append(dot);
const pop = h('div', 'hpop');
pop.id = 'healthPop';
wrap.append(pop);

// The lines of the current state: rendered in block 1 and announced as the dot's aria-description.
function curLines(c, l) {
  return probing
    ? [`Testing ${connName(c)}...`]
    : !l
      ? [`${connName(c)}: nothing ran yet.`, 'Click to test now.']
      : [`${connName(c)}: ${KIND[l.kind ?? 'ok']}`, `Last run ${fmtMoment(l.at)}, ${fmtAgo(l.at)}${l.ok || l.kind === 'slow' ? `, took ${fmtTook(l.latencyMs)}` : ''}`, 'Click to test now.'];
}

// Block 1 of the popover: the swatch of the current state and the same lines the old title had.
function currentBlock(c, l) {
  const lines = curLines(c, l);
  return h('div', 'hcur', swatch(swatchOf(l)), h('div', 'hlines', ...lines.map((t, i) => h(i === 0 ? 'b' : 'i', '', t))));
}

// Block 2: the legend, one row per dot state with its swatch (mockup F8 "Health dot states" card).
// The dim detail column carries the mockup's illustrative example strings, byte-identical.
const LEGEND = [
  ['ok', 'ok', 'Last run 14:05, 5 min ago, took 3.4 s'],
  ['minor', 'slow', 'Last run 14:05, 5 min ago, took 14.2 s'],
  ['minor', 'rate limited', 'Last run 13:58, 12 min ago'],
  ['major', 'auth error', 'Last run 17 Dec 09:12, 1 d ago'],
  ['major', 'network error', 'Last run 13:40, 2 h ago'],
  ['', 'nothing ran yet.', 'Click to test now.'],
  ['probe', '', ''],
];
function legendBlock(c) {
  return h('div', 'hleg', h('h4', '', 'Health dot states'), ...LEGEND.map(([cls, state, detail]) => h('div', 'hst', swatch(cls), h('span', 'wst', state ? `${connName(c)}: ${state}` : `Testing ${connName(c)}...`), h('span', 'wdet', detail))));
}

function paint() {
  const c = WS ? arbiterConn(squadOf(WS)) : undefined;
  const l = healthOf(c);
  dot.className = swatchOf(l); // '' = gray, 'probe' = the spinner; no title attribute: the popover replaces the native tooltip
  dot.setAttribute('aria-description', curLines(c, l).join(' ')); // keyboard and screen reader users get the state too
  pop.replaceChildren(currentBlock(c, l), legendBlock(c));
}

const open = () => pop.classList.add('open');
const close = () => pop.classList.remove('open');
wrap.addEventListener('pointerenter', open);
wrap.addEventListener('pointerleave', close);
dot.addEventListener('focus', open); // hover-only leaves keyboard users without the legend
dot.addEventListener('blur', close);

// The explicit probe: one cheap call through the connection of the open workspace's squad. The outcome
// lands on the stream like a real run, so the dot recolors by itself; the answer text is not shown.
dot.onclick = async () => {
  if (!WS || probing) return;
  probing = true;
  paint();
  try { await postJson('/api/connections/probe', { ws: WS }); } catch {}
  probing = false;
  paint();
};
paint();
