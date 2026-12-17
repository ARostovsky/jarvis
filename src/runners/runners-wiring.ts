// Pure pieces of the jobs wiring: prompt text with its gating, the arbiter's tool names, the `[runners]` message. No SDK, no state.
import { join, resolve } from 'node:path';
import type { Change } from './runners.ts';
import { getRunnersConfig } from './runners-config.ts';

export const jobsOn = () => getRunnersConfig().enabled;
const mcp = (names: string[]) => names.map((t) => `mcp__jarvis__${t}`);
// Only the arbiter ever gets these: they are in no tool list of agents or sub-agents.
export const JOBS_TOOLS = mcp(['list_runner_sources', 'watch_runners', 'clear_runners', 'runners_status', 'cancel_runner']);
export const PROPOSE_TOOLS = mcp(['propose_runner_source']);
export const jobsToolNames = (notes?: string) => (jobsOn() ? [...JOBS_TOOLS, ...(notes ? PROPOSE_TOOLS : [])] : []);

// The repo root, for the template path in the offer text (the server's own location, not the workspace's).
export const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

export const JOBS_RULES = `Long jobs (pipeline runs, CI, deploys, training) are watched by runner sources. list_runner_sources shows the ones you may use. Right after you or an agent start a job that a runner source covers, call watch_runners with its ids and short labels. Jarvis then polls it without any model turn, shows it to the user in the jobs panel, and sends you one batched "[runners]" message whenever a job changes state (failed, finished or any other change). Cost and other slow numbers come from the runner source on a slower schedule; do not look them up yourself. Only you call watch_runners and clear_runners; agents and sub-agents never do. Drop rows with clear_runners (given ids, or all but the current jobs). Never check a watched job yourself: no Bash, no cron, no sleep loop. If you need its state, call runners_status. Never spawn an agent or send an agent a message only to check, fetch or print the status of a job. That costs a turn of the agent and a turn of yours each time. Status is a script's job, not an agent's. For a job no runner source covers, check it once when the user asks, and do not loop.`;

export const NO_NOTES_SENTENCE = 'Building a new runner source needs a notes folder for this workspace. If the user asks for one, tell them to set a notes folder in the tab menu first.';

export const offerRules = (notes: string, root = REPO_ROOT) => `Offer to build a runner source when a long job has no runner source and someone keeps checking its status: the user asks about it a second time, you are about to check it a second time, or you are about to schedule a cron, a sleep loop or an agent for it. Before you offer, invoke the skill "jarvis-skills:runner-offer" and follow it; the decision is recorded in ${notes}/runners.md. Never offer during an urgent task or in the same message as a failure report. The agent that builds it is told: "Read and follow ${join(root, 'templates', 'runner-source', 'SKILL.md')}."`;

// The arbiter's jobs paragraph, or '' when runners are off (enabled false in runners.json). The offer, template path and propose_runner_source need a notes folder as well.
export function jobsPrompt(notes?: string, root = REPO_ROOT): string {
  if (!jobsOn()) return '';
  return `\n${JOBS_RULES} ${notes ? offerRules(notes, root) : NO_NOTES_SENTENCE}`;
}

// One batched message for a poll round. Text from runner sources is untrusted: every value is quoted, lines are capped.
export function jobsMessage(changes: Change[]): string {
  const names = [...new Set(changes.map((c) => c.source))];
  const q = (s: string | undefined, n = 200) => (s ? ` ${JSON.stringify(s.slice(0, n))}` : '');
  const lines = changes.slice(0, 25).map((c) => `  - ${c.id}${c.label ? ` (${JSON.stringify(c.label.slice(0, 80))})` : ''} [${c.source}${c.runnerId ? `, runner ${c.runnerId}` : ''}]: ${c.from} -> ${c.to}${c.detail ? `, detail${q(c.detail)}` : ''}${c.step ? `, step${q(c.step)}` : ''}${c.error ? `, error${q(c.error, 300)}` : ''}${c.link ? `, ${c.link}` : ''}`);
  if (changes.length > 25) lines.push(`  - ... and ${changes.length - 25} more, call runners_status`);
  return `[runners] Status from runner source ${names.join(', ')}, not from the user. Job state changes:\n${lines.join('\n')}`.slice(0, 6000);
}

// What the arbiter is told when the user approves a runner source.
export const approvedNote = (name: string) => `[runner sources] The user approved runner source ${name}. It is ready: call list_runner_sources, then watch_runners for the jobs in flight, and record it in the notes.`;
