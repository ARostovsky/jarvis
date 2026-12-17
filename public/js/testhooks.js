import { panelBox, setPanel } from './panelgeom.js';
import { agents, es, panelMap, replaying, selected, setSelected, setWS, WS, wsLive } from './state.js';
import { select } from './select.js';
import { handlers } from './events.js';
import { archivedSig } from './archived.js';
import { held } from './voice.js';
import { loadRunnerSources, openRunnerSources } from './runners.js';
import { loadConnections } from './connections.js';
import { connect } from './stream.js';
import { fmtDur } from './panels/jobrows.js';
import { renderMd } from './markdown.js';
import { fmtTs } from './util/time.js';
import { toast } from './util/toast.js';
import { renderPanels } from './panels/body.js';
// The e2e specs read and drive the app through these globals. Nothing in the app itself uses them.
const hooks = { wsLive, panelMap, renderPanels, connect, handlers, agents, select, fmtTs, renderMd, toast, loadConnections, openRunnerSources, loadRunnerSources, setPanel, fmtDur };
for (const [k, v] of Object.entries(hooks)) window[k] = v;
const live = { selected: [() => selected, setSelected], WS: [() => WS, setWS], es: [() => es], replaying: [() => replaying], archivedSig: [() => archivedSig], panelBox: [() => panelBox], held: [() => held] };
for (const [k, [get, set]] of Object.entries(live)) Object.defineProperty(window, k, { get, set, configurable: true });
