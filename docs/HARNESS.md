# Harness: verdict, gate and session limits

What the server checks on its own around an agent's work. Internals: [ARCHITECTURE.md](ARCHITECTURE.md).

## Session limits

Every coding-agent session (not Jarvis itself, not probes) gets two limits from the `limits` block of its squad in `squads.json` ([CONNECTIONS.md](CONNECTIONS.md)):

| Squad field | Default | Meaning |
|---|---|---|
| `limits.maxTurns` | `1000` | Most turns before the query stops (the SDK's `maxTurns`; a turn is a user message and the assistant response) |
| `limits.maxBudgetUsd` | `50` | Session spend guard, not the squad ceiling |

A squad without a `limits` block uses the defaults. The turn limit goes to the SDK as set: a turn that hits it ends with an error and the report to Jarvis names the limit. The budget is a graceful stop: at 80% of it the server injects one wrap-up notice into the agent's next turn (commit, report, stop itself); at 100% the session stops at a turn boundary, granting exactly one wrap-up turn per session. The SDK's own `maxBudgetUsd`, set 50% above the squad limit, stays as a backstop, so a single huge turn that jumps past both still ends the session mid-turn; a connection model entry without real pricing (no `pricing` block, or all rates 0) runs without the SDK backstop, since the SDK prices it from its own table and would kill a session jarvis counts as $0. The built-in Anthropic login always keeps the backstop. The budget counts per session (one SDK query, restart the agent to reset it) and only priced turns accrue: models without prices and the built-in Anthropic login's `total_cost_usd` follow the same accounting as the tab totals ([CONNECTIONS.md](CONNECTIONS.md#cost)).

## Verdict

Prompts make an agent start its final message with `VERDICT: verified|partial|failed`. The server reads only the first non-empty line: keyword in upper case, value in any case, optional heading, list, bold or backtick markers before or around it. A quote (`> VERDICT: ...`), a line further down, a code block or `verified-ish` is `none`, and so is a failed turn. The `result` event logs it as `verdict`. With a parsed verdict the report to the parent ends with `[server: parsed VERDICT <v>]`; with `none` the report is unchanged.

## Gate

Off by default. The command comes from the first of these that has one:

1. Env override: `JARVIS_VERIFY_GATE` is a JSON object from repo path (exactly as the agent's repo) to a shell command, e.g. `{"/home/me/app": "npm run check && npm test"}`.
2. The file `gate` in the root of the workspace's notes folder (for example `<notes>/gate`). Its whole trimmed content is the command, run with `sh -c`; several lines are fine. The file may not exist yet in a new project (it appears when someone writes it into the notes). A missing or empty file means no gate. It applies only to agents whose repo is the workspace's own project repo; agents in other repos get no file gate. Without a notes folder or a project repo there is no file gate. The file is read each time a gate starts, so an edit counts from the next run, no restart needed.
3. Otherwise no gate.

`<notes>/gate` is trusted and not protected: agents have the notes folder and can write the file. `JARVIS_VERIFY_GATE_TIMEOUT_S` (default `600`) is the time limit.

When an agent that has a parent reports `VERDICT: verified`, its repo has a gate and its worktree has changes, the command runs once with `sh -c` in the agent's worktree. The agent counts as running meanwhile, so a lead waits for it. The report then carries `[server gate passed: <cmd> (<n>s)]`, or, after a non-zero exit or a timeout, a line (with the duration, `(<n>s)`, after the command) saying the verdict is downgraded from verified to partial because the gate failed, with the last output (30 lines, at most 1500 characters). The `result` event keeps the agent's own verdict.

An agent that changed nothing runs no gate: its worktree has no uncommitted or untracked file (`git status --porcelain` is empty) and HEAD and its branch are still on the commit it was created from (`base` in the `spawned` event; a reset to another commit counts as a change). Files that git ignores (`.env`, generated config) are not changes, and neither are files hidden with `git update-index --skip-worktree` or `--assume-unchanged`, and dirty submodules are left out of the status. Read-only agents (planners, reviewers, advisors) are the usual case. The report then ends with `[server: parsed VERDICT verified]` and `[server gate skipped: no changes in worktree]`, the log says `gate skipped: no changes`, and the verdict stays as it is. An agent without a git worktree, one without a recorded `base` (old logs, a pipeline item worktree) and a failed check all run the gate as before.

A verified report with another turn already queued before the result runs no gate: the parent gets `[server: parsed VERDICT verified]` without a gate line, and the report of the next turn is gated.

A message that arrives during the git work at the end of a turn (changes check, conflict check) is different: no gate runs for the finished turn, and its report is dropped. The next turn reports. A stop there ends the session at once, as during a gate.

The gate is dropped, its process group killed and no report sent when the agent is stopped, deleted or archived, gets a new message (the log says `gate cancelled: new turn`) or the session ends. The same happens when the server stops (SIGTERM, SIGINT, SIGHUP or exit); after a restart the agent is treated as a lost turn. The log shows `gate running: <cmd>` while it runs. A gate that is not a verified report of a finished turn (/compact, interrupted turn, lead still waiting for children) does not run.

Gates are not serialized. Gates of one repo that start servers on fixed ports (for example `npm run e2e`) can fail each other: give them separate ports in the command (`E2E_PORT=7810 npm run e2e`).
