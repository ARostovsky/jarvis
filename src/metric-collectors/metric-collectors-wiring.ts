// Pure pieces of the metric collectors wiring: the arbiter's prompt paragraph with its gating, and its tool names. No SDK, no state.
import { join } from 'node:path';
import { NO_NOTES_SENTENCE, REPO_ROOT } from '../runners/runners-wiring.ts';
import { getCollectorConfig } from './metric-collectors-config.ts';

// Metric collectors are their own feature with their own config file: `enabled: false` in metric-collectors.json turns them off, whatever the runners do.
export const metricCollectorsOn = () => getCollectorConfig().enabled;
const mcp = (names: string[]) => names.map((t) => `mcp__jarvis__${t}`);
// Only the arbiter ever gets these. Approval stays with propose_metric_collector.
export const METRIC_COLLECTOR_TOOLS = mcp(['list_metric_collectors', 'metric_collector_status']);
export const COLLECTOR_PROPOSE_TOOLS = mcp(['propose_metric_collector']);
export const metricCollectorToolNames = (notes?: string) => (metricCollectorsOn() ? [...METRIC_COLLECTOR_TOOLS, ...(notes ? COLLECTOR_PROPOSE_TOOLS : [])] : []);

export const METRIC_COLLECTOR_RULES = 'Metric collectors show the current numbers of a system (load, queue, cache, nodes) and its verdict in the Metrics panel. Jarvis polls them with no model turn and keeps 24 hours of history. list_metric_collectors shows the ones you may use; metric_collector_status gives the current values from Jarvis memory and runs nothing. Nobody tells you when a value changes: the panel is for the user. When the user asks how such a system is doing, call metric_collector_status; never read those numbers by hand, with a script, a cron or an agent.';

export const collectorOfferRules = (notes: string, root = REPO_ROOT) => `Offer to build a metric collector when someone keeps asking for the numbers or the verdict of a system that has no jobs to track (load, queue depth, hit rate, cluster size): the same offer, record and approval as for a runner source (skill "jarvis-skills:metric-collector-offer", decision in ${notes}/metric-collectors.md), but the data are numbers and verdicts with no lifecycle. The agent that builds it is told: "Read and follow ${join(root, 'templates', 'metric-collector', 'SKILL.md')}." It is proposed with propose_metric_collector.`;

// The arbiter's metric collectors paragraph, or '' with the runners off. The offer, template path and building need a notes folder as well.
export function metricCollectorsPrompt(notes?: string, root = REPO_ROOT): string {
  if (!metricCollectorsOn()) return '';
  return `\n${METRIC_COLLECTOR_RULES} ${notes ? collectorOfferRules(notes, root) : NO_NOTES_SENTENCE}`;
}

// What the arbiter is told when the user approves a metric collector.
export const approvedNote = (name: string) => `[metric collectors] The user approved metric collector ${name}. It shows in the Metrics panel now; call metric_collector_status to read it, and record it in the notes.`;
