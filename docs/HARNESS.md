# Harness: session limits

What the server enforces around an agent's work. Internals: [ARCHITECTURE.md](ARCHITECTURE.md).

## Session limits

Every coding-agent session (not Jarvis itself, not probes) gets two hard limits from the SDK:

| Variable | Default | Meaning |
|---|---|---|
| `JARVIS_AGENT_MAX_TURNS` | `1000` | Most turns before the query stops (the SDK's `maxTurns`; a turn is a user message and the assistant response) |
| `JARVIS_AGENT_MAX_BUDGET_USD` | `50` | Most spend of one session |

`0` switches a limit off. The turn ends with an error and the report to Jarvis names the limit and its variable. The budget counts per session (one SDK query): once it is hit, every later turn stops at once, so restart the agent to reset it.

