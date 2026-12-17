// Pure pieces of the metrics wiring: the arbiter's prompt paragraph with its gating, and its tool names. No SDK, no state.
import { join } from 'node:path';
import { jobsOn, NO_NOTES_SENTENCE, REPO_ROOT } from '../runners/runners-wiring.ts';

// Metric sources need the jobs machinery (approval, tools), so they are off with `enabled: false` in runners.json too. JARVIS_METRICS=0 turns off only the metrics.
export const metricsOn = () => jobsOn() && process.env.JARVIS_METRICS !== '0';
const mcp = (names: string[]) => names.map((t) => `mcp__jarvis__${t}`);
// Only the arbiter ever gets these. Approval stays with propose_runner_source.
export const METRICS_TOOLS = mcp(['list_metric_sources', 'metrics_status']);
export const metricsToolNames = () => (metricsOn() ? METRICS_TOOLS : []);

export const METRICS_RULES = 'Metric sources show the current numbers of a system (load, queue, cache, nodes) and its verdict in the Metrics panel. Jarvis polls them with no model turn and keeps 24 hours of history. list_metric_sources shows the ones you may use; metrics_status gives the current values from Jarvis memory and runs nothing. Nobody tells you when a value changes: the panel is for the user. When the user asks how such a system is doing, call metrics_status; never read those numbers by hand, with a script, a cron or an agent.';

export const metricsOfferRules = (notes: string, root = REPO_ROOT) => `Offer to build a metric source when someone keeps asking for the numbers or the verdict of a system that has no jobs to track (load, queue depth, hit rate, cluster size): the same offer, record and approval as for a runner source (skill "jarvis-skills:runner-offer", decision in ${notes}/runners.md), but the data are numbers and verdicts with no lifecycle. The agent that builds it is told: "Read and follow ${join(root, 'templates', 'metric-source', 'SKILL.md')}." It is proposed with propose_runner_source like a runner source.`;

// The arbiter's metrics paragraph, or '' with the runner feature off (`enabled: false` in runners.json) or JARVIS_METRICS=0. The offer, template path and building need a notes folder as well.
export function metricsPrompt(notes?: string, root = REPO_ROOT): string {
  if (!metricsOn()) return '';
  return `\n${METRICS_RULES} ${notes ? metricsOfferRules(notes, root) : NO_NOTES_SENTENCE}`;
}

// What the arbiter is told when the user approves a source: by kind, so a metric source is not sent to watch_runners.
export const approvedNote = (name: string, kind: string) => kind === 'metrics'
  ? `[runner sources] The user approved metric source ${name}. It shows in the Metrics panel now; call metrics_status to read it, and record it in the notes.`
  : `[runner sources] The user approved runner source ${name}. It is ready: call list_runner_sources, then watch_runners for the jobs in flight, and record it in the notes.`;
