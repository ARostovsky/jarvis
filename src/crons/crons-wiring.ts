// Pure pieces of the cron wiring: the arbiter's tool names and its prompt paragraph. No SDK, no state.

// Only the arbiter ever gets these: they are in no tool list of agents or sub-agents.
export const CRON_TOOLS = ['cron_create', 'cron_list', 'cron_delete', 'cron_update'].map((t) => `mcp__jarvis__${t}`);
// Crons have no config gate: the scheduler is part of the server, always on.
export const cronToolNames = () => [...CRON_TOOLS];

export const CRON_RULES = `Scheduled timers are Jarvis's own cron, not the SDK's: cron_create stores a timer in the server, so it survives agent stops, resets and server restarts, and the schedule runs in the server's local timezone. Use it for a periodic self-check of your own workspace ("*/29 * * * *" for every 29th minute) or a one-time reminder (recurring: false fires at the next match, then deletes itself); the prompt you give is delivered to you (or to the agent you name) as a message at each fire, exactly as if you had been sent it then. Never use a cron to poll a job: runner sources own that (watch_runners). A cron outlives the agent it targets: when that agent is stopped or gone, Jarvis queues the latest tick and delivers it at its next start; delete a cron whose work is done (cron_delete), fix one with cron_update. A workspace holds at most 12. The Crons panel shows the user every cron, its schedule and its next fire.`;

// The arbiter's cron paragraph. Crons are always on, so the paragraph always rides.
export const cronPrompt = (): string => `\n${CRON_RULES}`;
