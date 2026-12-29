# Harness: verdict, gate and session limits

What the server checks on its own around an agent's work. Internals: [ARCHITECTURE.md](ARCHITECTURE.md).

Contents:

- [Session limits](#session-limits)
- [Verdict](#verdict)
- [Gate](#gate)

## Session limits

Every coding-agent session gets two limits from the `limits` block of its squad in `squads.json` ([CONNECTIONS.md](CONNECTIONS.md)). The arbiter (Jarvis itself) and probes get none.

| Squad field | Default | Meaning |
|---|---|---|
| `limits.maxTurns` | `1000` | Most turns before the query stops (the SDK's `maxTurns`; a turn is a user message and the assistant response) |
| `limits.maxBudgetUsd` | `50` | Session spend guard, not the squad ceiling |

A squad without a `limits` block, or with a field omitted, uses the defaults for that field.

Turn limit:

- The limit goes to the SDK as set.
- A turn that hits it ends with an error, and the report to Jarvis names the limit.

Session budget:

- The budget is a graceful stop, not a hard kill.
- At 80% of the budget the server injects one wrap-up notice into the session as its own message: commit, report state, stop.
- At 100% the session stops at a turn boundary, granting exactly one wrap-up turn per session.
- Both markers log as notices (`notice: true`): server words, not the agent's, so a finish line's unfold and `read_agent` keep landing on the agent's own report, never on the marker.

SDK backstop:

- The SDK's own `maxBudgetUsd` stays as a backstop, set 50% above the squad limit.
- A single huge turn that jumps past both the squad limit and the backstop still ends the session mid-turn.

Unpriced models:

- A connection model entry without real pricing (no `pricing` block, or all rates 0) runs without the SDK backstop. The SDK prices such a model from its own table and would kill a session jarvis counts as $0.
- The built-in Anthropic login always keeps the backstop.

Accounting:

- The budget counts per session: one SDK query. Restart the agent to reset it.
- Only priced turns accrue. Models without prices and the built-in Anthropic login's `total_cost_usd` follow the same accounting as the tab totals ([CONNECTIONS.md](CONNECTIONS.md#cost)).

## Verdict

Prompts make an agent start its final message with `VERDICT: verified|partial|failed`.

Parsing rules:

- The server reads only the first non-empty line.
- The keyword must be upper case; the value is case-insensitive.
- Heading, list, bold or backtick markers before or around the keyword are fine.
- A quote (`> VERDICT: ...`), a line further down, a code block or `verified-ish` parses as `none`.
- A failed turn also parses as `none`.

Reporting:

- The `result` event logs it as `verdict`.
- The finish message to the parent is one header line, `[agent <id> finished, VERDICT: <v>, report N chars]`, where N is the full character count of the agent's last message; with `none` the VERDICT clause is replaced by `status <s>`, and a turn without reply text replaces the size clause with `no reply text, stored message unchanged` (the stored message `read_agent` serves is from an earlier turn and may be stale).
- A green report (parsed `verified`, no gate downgrade) sends no body at all. Any other outcome adds the first 500 chars of the report as a preview, then the server notes; no cut marker anywhere, the parent reads the full text with `read_agent` in one call.

## Gate

Off by default. The command comes from the first of these that has one:

1. Env override: `JARVIS_VERIFY_GATE` is a JSON object from repo path (exactly as the agent's repo) to a shell command, e.g. `{"/home/me/app": "npm run check && npm test"}`.
2. The file `gate` in the root of the workspace's notes folder, for example `<notes>/gate`:
   - Its whole trimmed content is the command, run with `sh -c`. Several lines are fine.
   - It applies only to agents whose repo is the workspace's own project repo. Agents in other repos get no file gate.
   - A missing or empty file, no notes folder or no project repo means no gate. The file may not exist yet in a new project; it appears when someone writes it into the notes.
   - The file is read each time a gate starts, so an edit counts from the next run. No restart needed.
3. Otherwise no gate.

`<notes>/gate` is trusted and not protected: agents have the notes folder and can write the file. `JARVIS_VERIFY_GATE_TIMEOUT_S` (default `600`) is the time limit.

When the gate runs:

- An agent that has a parent reports `VERDICT: verified`, its repo has a gate and its worktree has changes: the command runs once with `sh -c` in the agent's worktree.
- A report that is not a verified report of a finished turn runs no gate: /compact, an interrupted turn, or a lead still waiting for children.
- The agent counts as running meanwhile, so a lead waits for it.
- The report then carries `[server gate passed: <cmd> (<n>s)]`.
- After a failure (non-zero exit, a kill signal or a timeout) the report carries a line with the duration `(<n>s)` after the command, saying the verdict is downgraded from verified to partial because the gate failed, with the last output (30 lines, at most 1500 characters).
- The `result` event keeps the agent's own verdict.

No changes, no gate:

- An agent that changed nothing runs no gate.
- No change means: `git status --porcelain` is empty (no uncommitted or untracked file), and HEAD and its branch tip are still on the commit the agent was created from (`base` in the `spawned` event). A reset to another commit counts as a change.
- Files that git ignores (`.env`, generated config) are not changes. Files hidden with `git update-index --skip-worktree` or `--assume-unchanged` are not changes either. Dirty submodules are left out of the status.
- Read-only agents (planners, reviewers, advisors) are the usual case.
- The report then is the green one-line header followed by `[server gate skipped: no changes in worktree]` as its own line, the log says `gate skipped: no changes`, and the verdict stays as it is.
- An agent without a git worktree, one without a recorded `base` (old logs, a pipeline item worktree) and a failed check all run the gate.

Turns and messages around the gate:

- A verified report with another turn already queued before the result runs no gate: the parent gets the green one-line header with no gate note, and the report of the next turn is gated.
- A message that arrives during the git work at the end of a turn (changes check, conflict check) runs no gate for the finished turn, and its report is dropped. The next turn reports. A stop there ends the session at once, as during a gate.
- The gate is dropped, its process group killed and no report sent when the agent is stopped, deleted or archived, gets a new message (the log says `gate cancelled: new turn`) or the session ends. The same happens when the server stops (SIGTERM, SIGINT, SIGHUP or exit); after a restart the agent is treated as a lost turn.
- The log shows `gate running: <cmd>` while it runs.
- The marker lines (`gate running`, `gate skipped`, `gate cancelled`) are `text` events with `notice: true`: server words, not the agent's, so the report-text unfold behind a finish line and `read_agent` keep landing on the agent's real report.

Concurrency:

- Gates are not serialized.
- Gates of one repo that start servers on fixed ports (for example `npm run e2e`) can fail each other: give them separate ports in the command, e.g. `E2E_PORT=7810 npm run e2e`.
