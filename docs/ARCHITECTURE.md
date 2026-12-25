# Jarvis: technical documentation

This file is for people (and their coding agents) who want to change Jarvis. The [README](../README.md) explains what Jarvis is and the [usage guide](USAGE.md) covers using it in detail. The runner source contract is in [RUNNERS.md](RUNNERS.md), the metric collector contract in [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md), voice input in [VOICE.md](VOICE.md), the notes folder in [NOTES.md](NOTES.md) and connections, models and squads in [CONNECTIONS.md](CONNECTIONS.md). Here you find how it is built, where each thing lives, and how to extend it without breaking the guarantees it makes.

## Contents

- [Design in one paragraph](#design-in-one-paragraph)
- [Repository map](#repository-map)
- [Running and checking](#running-and-checking)
- [Release and install](#release-and-install)
- [Runtime model](#runtime-model)
- [Panels, jobs and open items](#panels-jobs-and-open-items)
- [Connections and squads](#connections-and-squads)
- [Events](#events)
- [Persistence and restart](#persistence-and-restart)
- [Workdirs, git worktrees, deleting and archiving](#workdirs-git-worktrees-deleting-and-archiving)
- [HTTP API](#http-api)
- [Web UI](#web-ui)
- [Telegram bridge](#telegram-bridge)
- [Configuration](#configuration)
- [Invariants you must keep](#invariants-you-must-keep)
- [Recipes: common changes](#recipes-common-changes)
- [Conventions](#conventions)
- [Known shortcuts](#known-shortcuts)

## Design in one paragraph

A Node process (`src/server/server.ts`) hosts one or more **workspaces**. Each workspace has an **arbiter**, shown to the user as **Jarvis**: a Claude Agent SDK session whose only job is to plan and delegate. The id stays `arbiter` in events, `parentId` and the `workspaces/<ws>/arbiter` folder, so logs written by older servers keep working. The arbiter gets MCP tools to spawn other SDK sessions (**agents**), message them, read their output and stop them. An agent can spawn its own **sub-agents** (max depth 2) only when the arbiter spawned it with `lead: true`. Every agent runs in its own git worktree on branch `jarvis/<id>` (a logist: `jarvis/<logist id>-<hash8 of its workspace id>`). Every change of state becomes an **event** on an in-process `EventEmitter`. Events are appended to `events.jsonl` and streamed to the browser over SSE. The browser (`public/index.html`, one file, no build) draws the agents as a graph and sends commands back as JSON POSTs. On restart the server replays `events.jsonl` to rebuild everything, and SDK sessions resume by session id.

```mermaid
flowchart LR
  UI["Browser<br/>public/index.html"] -- "JSON POST /api/say, /api/send, /api/answer ..." --> S["src/server/server.ts<br/>HTTP, loopback only"]
  S -- "SSE /api/events?ws=id" --> UI
  S --> W["Workspace<br/>createWorkspace() in src/agents/agents.ts"]
  W -- "emit(type, data)" --> BUS(("bus<br/>EventEmitter"))
  BUS --> LOG[("events.jsonl")]
  BUS --> S
  W --> ARB["Arbiter session<br/>Agent SDK query()"]
  ARB -- "MCP: spawn_agent, send_to_agent ..." --> W
  W --> A1["Agent session<br/>git worktree jarvis/&lt;id&gt;"]
  W --> A2["Agent session"]
  A1 -- "MCP: spawn_agent (depth 2)" --> W
```

## Repository map

`src/` is split by feature: `server/` (HTTP and shared helpers), `agents/`, `runners/`, `metric-collectors/`, `pipeline/`, `notes/`, `panels/`, `voice/`, `telegram/`.

- **`src/server/tmpguard.ts`** - the temp-volume guard. `startGuard` runs from server.ts; `JARVIS_TMPGUARD=0` disables it (tests).
  - Sweeps Jarvis's own `/tmp` leftovers: exact mkdtemp name patterns (`isOwnName`) and age (the newest mtime of the dir and everything in it, an lstat walk without following symlinks that stops at the first newer entry). A dir over 200k entries or with a read error is kept.
  - Sweeps stopped agents' claude dirs (own slugs only, `ownSlugs`).
  - Removes an agent's dir when its session has ended (`dropTmp` in agents.ts): only in the default on-disk root, never under plain `/tmp/claude-<uid>` or a user-set `CLAUDE_CODE_TMPDIR`, and never while any running agent of any workspace shares the cwd.
  - Inode/space check with one chat notice per crossing (`Workspace.notice`).
  - Sessions get `CLAUDE_CODE_TMPDIR=~/.cache/jarvis/claude-tmp` (`claudeEnv` in agents.ts).
- **`src/agents/agents.ts`** - the composition root and a permanent re-export facade: the `createWorkspace` closure, the workspace registry, the SDK session pump and the blocks that wire squads, roles, logists, cost and health together.
  - The plain leaves live in their own modules and import only `agents-types`, never `agents.ts`: `agents-types.ts` (types, constants, `sdkLimits`, `claudeBinary`), `agents-prompts.ts` (system prompts and tool-name lists), `agents-notes.ts` (notes stamps and claims, `prepareNotes`, `commitNotesAsync`), `agents-worktree.ts` (worktree and commit helpers), `agents-probe.ts` (`askQuick`, `probeSquad`), `agents-roles.ts` (role resolution, the role list of the spawn tool, `effortFor`), `agents-squads.ts` (`setWorkspaceSquad`), `agents-spawn.ts` (the `spawn_agent` tool), `agents-cost.ts` (`turnCost`, `budgetStep`), `agents-ceiling.ts` (`squadCeiling`), `reports.ts` (the report kinds and the shared folders, `reportAt`, the validation behind `send_report`).
  - Next to them: `connections.ts` (the gateway store, models, effort maps, `testConnection`), `squads.ts` (the squad store, resolution, delete guards), `logists.ts` (the logist lifecycle over an injected clock and spawn/stop hooks).
  - `command-durations.ts`: the machine-wide `command-durations.jsonl` behind the everyone `cmd_estimate` tool.
    - One line per completed Bash tool call of any agent, `{t, key, project, durS, ms}`, written from the `tool_result` handling of the pump.
    - `key` is `normalizeCommand()` of the raw command, so the raw command line is never stored.
    - `pruneCmdDurations()` at server start keeps the newest 50 per key and 30 days; `cmdEstimate()` answers `{count, medianS, p90S, lastS}` of one key.
  - `sleep-guard.ts`: the anti-sleep refusal of the live `PreToolUse` hook. `blindSleepS()` sums the durations of a Bash command's top-level unconditional `sleep` segments (0 when a control word such as `while`/`if`/`break` makes the wait conditional); `sleepRefusal()` returns the deny text when that sum is over `SLEEP_LIMIT_S` (30) and the call is a foreground Bash one; `sleepHooks()` builds the Options hook that fires in every permission mode. Test: `test/agents/sleep-guard.test.ts`.
  - Field rules of the two config files: `connections.schema.json`, `squads.schema.json`; [CONNECTIONS.md](CONNECTIONS.md) is the user-facing page.
- **`src/agents/agents-memory.ts`** - tiered agent memory (see Agent memory). Test: `test/agents/memory.test.ts`.
  - Resolves a session's `autoMemoryDirectory`: an explicit `memoryTask` spawn option (slug `[a-z0-9-]{1,40}`), over the project tier of a git repo, over the workspace tier.
  - The deny rules that keep global and foreign memory folders read-only: settings deny rules plus a live `canUseTool` guard.
  - `memory_promote`: copy up into global, project or workspace, 32 KB per file, secret-shape scan, idempotent `MEMORY.md` index under a lockfile; a promote into the global tier only stages the file for the user's approval (see Agent memory).
  - The staging store behind that gate (`stageGlobalPromote`, `approveGlobalPromote`, `rejectGlobalPromote`, `pendingGlobalPromotes`, `stagedPromoteContent`) and `globalMemoryDir` with its `JARVIS_GLOBAL_MEMORY_DIR` override.
  - `memory_task_remove`: removes a task folder, lists the deleted files, warns while live agents still hold the slug.
  - The arbiter-only injection of the global index, capped at 4 KB, and the `JARVIS_MEMORY` kill switch.
- **`src/server/perf.ts`** - latency logging to `server.log`, no secrets and no message contents (true while `JARVIS_DEBUG_LOGS` is off; with it on, `debug-log.ts` below logs request and answer bodies, never API keys). Test: `test/server/perf.test.ts`.
  - `timed()` / `logSlow()`: a git call or step over `JARVIS_SLOW_EXEC_MS` (default 500) logs `slow <what> <workspace id>[/<agent id>] <ms>ms ok|fail`; used by the conflict check, the gate's changes check and `commitNotes` on the turn-end path.
  - `startLagMonitor()`: event-loop delay sampled every second, one `event loop lag max .. p99 ..` line per 10 s over `JARVIS_LAG_MS` (default 250).
  - In `server.ts`: `slow request <method> <path> <status>` over `JARVIS_SLOW_REQUEST_MS` (default 500; not for the `/api/events` and `/api/health` streams) and `slow snapshot <ws> <events> <bytes>` for the SSE replay.
  - Keep git and other blocking work off the turn-end path of `pump`: use the async helpers (`gitA`, `wtGitA`, `commitNotesAsync`).
- **`src/server/debug-log.ts`** - extended debug logging to `server.log` under the `JARVIS_DEBUG_LOGS` env flag (default off: no line, no other change). Test: `test/server/debug-log.test.ts`.
  - `debugRequest()` / `debugResponse()` log method, URL, status and bodies (excerpt at 8 KB) of the HTTP requests Jarvis itself sends: the LLM gateway test in `connections.ts`, the Telegram bridge's `tg()` / `jarvis()` calls and its `/api/events` / `/api/health` stream readers.
  - Browser requests are not logged; the bridge's `--pair` mode is not instrumented. Telegram URLs are redacted; API keys are never logged.
- **`src/server/log-rotate.ts`** - `rotateLog()`: keeps two runs of `server.log` history (`.1`, `.2`) by rename when `bin/jarvis.mjs` starts a new server and at a soft restart, never throws.
- **`src/server/limits.ts`** - optional daemon resource limits from `JARVIS_LIMIT_*` (default off, no built-in numbers).
  - `limitedCommand()` turns them into `systemd-run --user --scope --slice=jarvis.slice -p ... --` around the server command for `bin/jarvis.mjs` start and for the plain stop + start restart path. Percent values use the CPU count and RAM.
  - A bad value, or a failing probe of the same wrapper with `true`, returns the plain command and a `limits skipped: ...` note.
  - In scope mode systemd-run execs the command in place, so `server.pid` stays the daemon pid.
  - The soft restart handoff spawns the new server directly, so the scope is not re-applied (one log line says so).
- **`src/server/slug.ts`** - journal keys of workspaces: `slugOf()`, `idSuffix()`, `journalKey()` (slug capped at 40 characters plus the id suffix) and `uniqueSuffix()` for new ids.
- **`src/server/health.ts`** - the health dot, from local outcomes only.
  - `recordOutcome()` (called by `pump` in `agents.ts` at each turn result, keyed by the session's connection key; `''` = the Anthropic login) classifies the error by type (`classify`): auth, network, server (5xx, overloaded) are major; rate limit and a slow first token (over 30 s from a send or tool result to the first top-level stream event, longest of the turn; `duration_api_ms` is cumulative, so it is not used) are minor.
  - Anything else (bad prompt, billing, tool error, abort) is ignored and changes nothing. An assistant error `unknown` is classified by its text (`API Error: 503`, `Connection error.`).
  - A query that yields a typed assistant error (`authentication_failed`) and then throws is recorded with the typed error; `classify` also knows `Invalid API key`.
  - There is no status page feed and no automatic probe: nothing runs without an explicit click, which goes through `probeSquad` (`agents-probe.ts`) and records its outcome like a real run. Outcomes of one connection never color another key.
- **`src/notes/notes-layout.ts`, `src/notes/openitems.ts`, `src/notes/openitems-wiring.ts`** - the notes folder layout, open items parser, index and the Open items panel source. Pure, no SDK. Everything is in [NOTES.md](NOTES.md#files).
- **`src/formats.ts`** - format versions of the files a user writes (pipeline spec `version`, runner and metric collector manifest `schema`).
  - `readVersion()`: missing = 1; not a positive integer, newer, or no longer supported: `FormatVersionError`.
  - `versionNotice()`: warning lines with the changes since; the `changes` table is the single source of the runtime text.
  - `changelogProblems()` (a test compares the table with `docs/FORMAT-CHANGES.md`) and `currentVersionProblems()` (a test compares the current versions the docs state with the table).
  - `formats()` returns the table and, only when the test-only `JARVIS_FORMATS_FILE` is set, the table of that JSON file.
- **`src/pipeline/pipeline.ts`** - pipelines, pure core, no SDK.
  - `queueItem()`: validates a hand-added item into the `queue` field of the state, which `refill()` drains first.
  - `parse(text, file?)`: YAML spec, zod schema and graph checks; every error reads `<file>:<line>:<col>: <key path>: <message>`, the position of the key from the `yaml` LineCounter.
  - `specFields()`: every key the schema accepts, which `test/pipeline/pipeline-skill.test.ts` compares with the authoring skill.
  - `apply()`/`reduce()`: fold the `pipeline_*` events into state.
    - An event type it does not know leaves the state unchanged, so a log written by a newer server never reads as a stop.
    - `PipelineState.entries` counts step entries and `ItemState.entered` is the place of an item in a step's line: set on `pipeline_item_added` and on a `pipeline_moved` into another step, kept by a move inside the step.
  - `launchPlan(st)`: runs the steps of `settle()` (waiting reruns, `refill()`, serial dispatch) on a copy with the status set to running and returns what would start, in order, for the `waiting` block of `renderStatus()` and its `resume would start` line.
  - `advance()`: checks one move against the spec, counts attempts, applies `on_exhausted` and the same-failure, open-escalation and budget rules.
  - `refill()`: fills the pool, keeping the slot of an escalated item (every escalated item holds its pool slot, at a serial step or anywhere else: `room()` counts those as held, and only a skip releases the slot); a serial start step needs no spawn count or `reusable()` call.
  - The pool is a hard cap on running items in every start path (`poolRoom()`: in flight below the pool): refill, `addItem`, a rerun and a resolve of an escalated item all pass it. A resolve below the cap takes back the slot the escalated item holds; at or above the cap (a pool lowered below the running items) `advance()` refuses it and the wiring answers the escalation as a skip and queues the rerun, so it starts when a slot frees, never above the cap.
  - From a list or counter source, `refill()` asks for an intake agent from an agent source and ends the pipeline at its goal. A list source starts the first listed id not yet in `items`, by id and never by position, so a reload with appended or re-added lines starts each new id once.
  - `sigOf()` drops signatures such as `none:none` before the same-failure count. The spec hash of a file list covers the items file too; a hash of the YAML alone, from an earlier run, still counts as unchanged.
  - `intake()`: checks the report of an agent source's intake agent (an item, `exhausted`, partial or failed).
  - `renderStatus()`, `seedLine()`, the spawn caps (`capHit()`: goal x 8 agents started, pool x 10 live) and `stalled()`.
  - `autoscaleStep()`: one `pool_autoscale` decision.
    - Every metrics entry is `{ name, actionRow }`, and the named row (id or label, never the collector's verdict) decides by its grow, hold or shrink value, worst wins.
    - Grow raises the pool by onGrow up to max, hold keeps it, shrink lowers it by onShrink (the effective deltas of the override layer over the spec's on_shrink/on_grow, default 1 each).
    - Every decision clamps the pool into the section's [min, max]: below min it rises at once, above max it falls at once.
    - A named row the collector does not print makes the tick pause the pipeline with an ESCALATE line; a value outside the three words holds the pool with the reason under the status.
    - The return also carries `reason`, a per-entry line of what kept the tick from growing, for the wiring's log line and hold note, undefined when every read row says grow.
  - The optional spec `pool` defaults to `defaults.pool` of the pipelines config. Examples in `templates/pipelines/`.
- **`src/pipeline/pipeline-script.ts`** - the process half of a script step, no SDK.
  - `runScriptCommand(argv, {cwd, timeoutMs})` starts one argv command, never a shell, and settles when it ends. Detached, so the timeout's group `SIGKILL` takes the whole child tree; `kill()` works before and after settle.
  - A spawn failure or a killed child settles with `code: null` and the `error` message; a timeout sets `timedOut`.
  - Captured stdout and stderr keep at most their last 512 KB each, so a chatty command cannot grow memory without bound.
  - Returns `{done: Promise<ScriptRun>, kill}` (`ScriptRun`: `code`, `stdout`, `stderr`, `timedOut?`, `error?`); the kill is the handle `stop()` uses on the commands of a stopped pipeline.
- **`src/pipeline/pipeline-wiring.ts`** - the per-workspace pipeline controller: persists the `pipeline_*` events, spawns step agents from the spec (owner arbiter), and holds the arbiter-only pipeline tools and the controller methods.
  - Persisted events: `pipeline_started` and `pipeline_reloaded` (both with `specVersion`, the spec format version of the file), `pipeline_item_added`, `pipeline_moved`, `pipeline_source`, `pipeline_dispatched`, `pipeline_agent_released`, `pipeline_advanced`, `pipeline_pool`, `pipeline_stopped`, plus the queue and rerun events below.
  - `pipeline_moved` with `rerun: true`: a resolve that starts a skipped or done item again. A done item needs `rerun: true` in `pipeline_advance`; the rerun waits in `reruns` like a skipped one when no slot is free.
  - On the rerun flag only, `apply()` moves `ref` to `ItemState.prevRefs` (last 10) and counts `rerunCount`, so logs written without the flag replay unchanged. `task()` fills `{{rerun}}` and `{{prev_refs}}`.
  - `advance()` refuses a ref in the item's `prevRefs` and, unless `ref_reuse`, a ref another item of the pipeline holds or held.
  - `pipeline_moved` with `verdict: 'resolve'`, `to: 'done'` and a `note` for `resolve: "done"`: an escalated or skipped item finished by hand.
    - `advance()` needs the note, checks no slot or cap and refuses a resolve that would reach a numeric goal while other items are in progress.
    - `apply()` keeps the note in `ItemState.reason`, which `renderStatus()` shows as `by hand: <note>`.
    - The controller collects the branch first unless `collect: false` and refuses the call when the collect fails, where a normal done escalates.
  - `pipeline_moved` with `heal: true`: an auto-heal. The first `escalate.rules` entry whose signature matches the failed report and whose `to` is `step:<name>` (an agent or script step) reruns the item into that step inside the same `advance` call, server-side: the event is a resolve in disguise (`resolve: true`, attempts reset, the item keeps its pool slot and never becomes an open escalation, so no `open_escalations` cap touches it), the item's `ItemState.heals` counts it per signature, and no ESCALATE line and no arbiter turn happen; the `pipeline_advance` result line (or the script step's log) says `auto-healed`.
    - Only the step's own routing escalation is healed: a cap redirect, a `holdDone` collect failure and a heal whose target hits a cap escalate and pause as before.
    - `apply()` does not register a healed move's signature in `PipelineState.signatures`, so healed failures never trip the cross-item `same_failure` pause.
    - The same `escalate.same_failure` number is the per-item heal limit: when `heals[sig]` has reached it, the next matching failure is not healed; the item escalates as any other (routed by `escalate.to`, since a step rule is no route) and the pipeline pauses with `Paused after N auto-heals of item <id> failed the same way`, which only a hand resume lifts. A hand resolve clears the item's `heals`.
  - `pipeline_item_unqueued`: the arbiter removed an item from the queue with `pipeline_advance(pid, <id>, resolve: "skip", note?)` before it started (`unqueue()`): it leaves `queue` and never existed in `items`. The same call drops a waiting rerun with `pipeline_rerun_dropped`. `advance()` skips an item in line at a serial step with a plain `pipeline_moved` to `skip`. A server older than this event pauses a pipeline whose log has it, so do not downgrade.
  - `pipeline_item_queued`: an item the arbiter added with `pipeline_advance(pid, "@add", new_item, position?)`; it goes into the persisted `queue` field of the state at `pos`, and `refill()` starts queued items before any source item, keeping the intake agent's pool slot free. A queued id is also in `{{seen}}` and refused from `@source`.
  - `pipeline_rerun_queued`: a skipped item the arbiter reruns while no pool slot is free (`slotFree()`: in flight plus the slots of escalated items (every escalated item holds its slot, at a serial step or anywhere else: only a skip releases the slot) plus the slot of a working intake agent), and the answer to a resolve of an escalated item that finds the running items at or above the pool (the item skips, releasing its slot, and its rerun waits); it goes into the persisted `reruns` field of the state.
  - `pipeline_rerun_dropped`: a waiting rerun that could not start, for example because a reload removed its step: it leaves `reruns`, the item stays skipped. `settle()` takes `reruns` first, before `refill()` drains `queue` and the source, through an inner `advance` call that returns only the move lines, so the pool is never exceeded and a stopped pipeline starts nothing.
  - `pipeline_advanced`: a record that changes no state. The server moved an item itself on a clean verified report or the final status of a watched row, a step with `arbiter: false`; the arbiter's own later `pipeline_advance` for the same item and agent is answered `already advanced by the server`; a log of the event under its older name is ignored.
  - Arbiter-only tools: `pipeline_start`, `pipeline_advance`, `pipeline_status`, `pipeline_stop`, `pipeline_list` and `pipeline_pool` (args `pid`, `pool`, `auto: true`, `every` or its alias `tickEvery`, `min`, `max`, `onShrink`, `onGrow`, `revert: true`).
    - `pool` is the stepper move, `auto` the hand-back, the autoscale fields write the workspace override layer through the same `parseOverridePatch` the HTTP manage route takes, and `revert` goes alone; `enabled: false` in the pipelines config removes the tools.
  - Controller methods: `pause(pid, reason?)`, `resume(pid)`, `setPool(pid, n)`, `setPoolAuto(pid)`, `next(pid)`, `manage(pid, b)` (the override write behind `POST /api/pipelines/<pid>/manage` and the tool's manage body) and `overview()` for the `/api/pipelines` routes.
  - `POST /api/pipelines/<pid>/resolve` is a thin adapter in `agents.ts` (`pipelineResolve`) over the same `advance` resolve moves, for the user: first answer wins, a stale resolve is refused by the item state, and a spec with `escalate.to: arbiter` is refused outright: only the arbiter answers those escalations. `POST /api/pipelines/<pid>/manage` is the same thin adapter shape (`pipelineManage` in `agents.ts`) over `manage`.
  - Errors carry `.status`: 409 for a refusal such as a wrong state, 400 for a bad pool; an unknown pid and an invalid spec file carry none; `resume` shares `resume(st)` with `pipeline_start {resume}`.
  - `pipeline_pool {pid, pool, source?: 'auto', reason?}` stores the pool set in the panel or written by autoscale: `apply()` puts it in `spec.pool` (the single effective number that `renderStatus()` shows, `(auto)` while autoscale owns it) and a later `pipeline_reloaded` keeps it. `reason` (autoscale only) says what held or shrank the pool, on the first tick of each hold episode and on every shrink tick.
  - A manual event on a spec with a `pool_autoscale` section suspends autoscale; `pipeline_autoscale {pid, on: true}` (the panel's Auto hand-back) records the return, and `{on: false}` is the same suspension.
  - A bigger pool calls `settle()` at once while the pipeline runs; a smaller pool stops no agent, starts nothing new until the running items fall below it (a resolve at the lowered cap waits as a rerun), and parked agents above it drain because the park limit refuses new ones.
  - Pool autoscale (`spec.pool_autoscale`, `autoscaleStep()` in `pipeline.ts`): one timer per running pipeline whose section is active reads the named metric collectors of the same workspace (read-only).
    - Every entry names an actionRow, and the grow, hold or shrink value of the named row (id or label, never the verdict) decides, worst wins: grow raises the pool by the effective `onGrow` up to the section's `max`, hold keeps it, shrink lowers it by the effective `onShrink` (the deltas of the workspace override layer over the spec's `on_shrink`/`on_grow`, default 1 each; the timer interval is the effective `every` the same way, so a manage-route edit reschedules the next tick at once).
    - Every decision clamps the pool into the section's [min, max]: below `min` it rises at once, above `max` it falls at once.
    - A tick that does not grow always leaves one compact `server.log` line (`autoscale <pid> <hold|shrink|pause> pool <n> -> <m>: <reason>`, the reason naming the entry, the row and its value, the missing or stale collector, its failed poll, or the growth a status source refused).
    - Every grow posts one chat line with the move, and the first tick of each hold or shrink episode posts one with the reason and writes its `pipeline_pool` event with `source: 'auto'` and the reason (`autoSaid` holds the episode flag, cleared when a tick grows again and on resume), so later ticks of the episode log only and the growth that ends one leaves a log line.
    - A row the collector does not print pauses the pipeline with an ESCALATE line, and the per-tick hold reason shows under the status through `autoNote()`.
  - `restore()` folds the logged events back into state.
  - `annotation()` builds the `[pipeline <pid>] ... route with pipeline_advance(...)` line that `report()` in `agents.ts` appends to a bound step agent's report for the arbiter (built from state, only on the finished report of an agent bound to an item in flight; an agent the user stopped or whose session threw reports its end too, and `pipeline_advance` needs its `agent`).
  - After a restart `restartNotes()` gives one note per item whose agent was cut off, and `pipeline_advance(..., retry: true)` runs that step again without using an attempt.
  - Chat lines (`announce()`: one `ESCALATE:` line per escalated item, the 80% budget notice, a server-started pause, and one line with counts when the pipeline ends; no table, nothing for plain moves or a user pause, resume, stop or reload) post through the chat with no arbiter turn, logged as a `text` event with `notice: true` (not the arbiter's last text, not sent to Telegram). A no-progress notice fires after 6 hours.
  - `pipelinePrompt(notes)` (the arbiter text, gated by the pipelines config; without a notes folder it has the rules but not the spec-writing instructions) and `seedLines()` for the reset seed.
  - A start warns when another workspace with the same notes folder works on a pipeline of the same name.
  - Sources: a list adds its entries, a counter adds `<pid>-<n>` each time a pool slot frees until the goal is covered, and an agent source starts one intake agent (`{{seen}}` = ids taken so far, last 200; `{{goal}}`) whenever the pool has room.
  - Intake routing: the arbiter routes the intake report with `pipeline_advance(pid, "@source", verdict, new_item | exhausted: true, agent)`.
    - `verified` with `new_item` adds the item (a repeated id or a full pool is refused and the intake agent stays bound).
    - `verified` with `exhausted: true` ends the source (the pipeline then ends once its items in progress are done).
    - `partial` fetches again; `failed` pauses the pipeline.
    - The `pipeline_source` event records the intake agent starting (`agent`) and ending (no `agent`, with its `costUsd`) and the exhausted flag, which `apply()` never recomputes for an agent source; a restart note offers `partial` for an intake agent that was cut off.
  - Script steps (`kind: script`, `command: [argv]`, optional `timeout_s`, else `defaults.scriptTimeoutS` of the pipelines config): the controller starts one command per item instead of an agent, through the optional `exec` and `scriptDir` deps (a workspace always has both; `checkScripts()` refuses a spec with a script step when one is missing, at start and at reload).
    - `startScript()` fills the command placeholders (`item.id`, `item.title`, `item.link`, `item.payload`, `item.slug`, `branch`, `base`, `pid`, `ref`, `reports_dir`, `last_report`, `attempt`, `prev_refs`, one whole argv word each).
    - Output goes to `<reports_dir>/<branch>.<step>.log` (the branch without its `hatari/` prefix, slashes to dashes: it already tells a same-titled pair apart; a 256 KB tail; an unwritable folder loses the log, not the move).
    - The exit code and the classification of `classifyScript()` decide the move: the last valid `VERDICT` line of stdout, else the code itself (0 is `verified`, anything else `failed`); a timeout fails with the signature `script-timeout`, a spawn failure or a killed child with `script-error` (no exit code); a `SIGNATURE` line passes on, and `REPORT`/`REF` lines (one word each) reach the move.
    - `advance()` routes the exit code first, then the classification, then `else`; a script step's own escalation note names the log path.
    - A dirty move (an escalation, a pause, a budget line, or a throw) wakes the arbiter through `arbiterNote`, wired to `systemNote` in `agents.ts` (the same delivery a dirty watch auto-move line gets).
    - A script step may be the start step (`refill()` counts no cap for it); the server applies the move itself and logs `pipeline_advanced {source: 'auto'}` whether or not the step says `arbiter: false` (`arbiter: true` is refused at parse time).
    - A stop and the pipeline's goal or exhausted end kill the commands of the pipeline through the handles; a reroute back into a step kills the running command first, so the handle map names the command that runs; a pause lets them finish. `restartNotes()` tells the arbiter to fail an interrupted command with `signature: "script-error"`.
  - Watch steps (`kind: watch`, `status_source: <name>`): the item waits on the external status of an id, its `ref`, and no step agent runs.
    - `pipeline_start` (and reload) refuses a spec whose status source is not approved, not enabled for the workspace, changed or off (`enabled: false` in `runners.json`), naming the step; the start step cannot be a watch step.
    - The step before it reports `REF: <external id>`, and the arbiter passes it as `ref` in the move into the watch step; the controller then enlists the ref in the pipeline's own poller (the same checks as `watch_runners`: approval, `idPattern`, `maxIds`) before the move is logged, so a refusal changes nothing, and a `ref` that another item already waits on is refused.
    - The status source stays arbiter-only and global per machine; no tool approves one.
    - A status change of a watched ref goes through `externalLine()` first (built from state; the caller must run every change through it before filtering, it applies auto-moves itself), whose tri-state verdict the shared `onChanges` handler in `agents.ts` (one handler, wired to both runners pollers) splits the poll part by:
      - `false` (no item waits on the id: the arbiter may watch it itself through `watch_runners`) keeps the change in the usual `[runners]` message;
      - `{ line }` keeps it and appends the `[pipeline <pid>]` line (for a final status, `done` gives `verified`, `failed` or `stopped` gives `failed`, `externalVerdict()`, it names the suggested verdict and the exact `pipeline_advance` call);
      - `true` drops the change whole, so a part of only quiet changes sends no message and costs no model turn.
    - A watch step with `arbiter: false` (its own flag or the pipeline's) owns its id while its item waits: `externalLine()` returns `true` for a status that is not final and for a final status the server applies itself (the suggested verdict through `advance()`, logging `pipeline_advanced {source: 'auto'}`; a clean move to `done` that ends the pipeline is quiet too: its finish is a chat line), while a dirty move (the move would escalate, a spawn on the target fails or pauses, `api.advance` throws, the output carries an ESCALATE or budget line, or the pipeline is paused) returns `{ line }` and wakes the arbiter.
    - Accepted overlap: if the arbiter itself watches an id X through `watch_runners` and a pipeline item later binds X, the pipeline never watches it twice: the jobs panel row stays the arbiter's own single row, the pipeline reads its state (for the panel payload and `restartNotes()`) and its changes reach the arbiter exactly as before while the item waits; once the item leaves, X is the arbiter's row alone again.
    - Any other watch step needs the arbiter: it confirms or changes the verdict, and `pipeline_advance` out of a watch step needs the item's own `ref`.
    - A final status is delivered whatever the source's `notify` says (`always` option of `createJobs()`), also when it is already final at the first poll (the first state of a new watch is no change) and after a restart: `restartNotes()` takes a lookup that reads the poller's row (or the arbiter's own row of the same id), and the poller rebuilds its rows at restore, so the first poll delivers what became final while the server was down.
    - After a restart `syncWatches()` (called once after `restore()`, not after each commit, so a cleared or unwatched row stays gone) re-enlists the watch row of every in-flight or escalated item at a watch step whose row is missing.
    - A watch step starts no agent, so it uses no live or spawn cap; `retry` is refused there.
    - The live state of the external run rides the pipeline panel payload (`PanelItem.run.row`, joined at publish time), never the jobs panel.
  - `pipeline_start {spec}` takes a catalog name or an absolute `.yaml` path (see `src/pipeline/pipeline-catalog.ts`); the spec is copied into `pipeline_started`, and the drift tick (every 5 s while a pipeline runs or is paused) hashes the file, and a list source's items file too, and applies a change at once as `reload(st, 'auto')`, which logs `pipeline_reloaded {reason: 'auto'}` with the new copy; an unreadable, invalid or refused file keeps the running snapshot and `drift()` shows the reason. There is no manual reload control.
  - `@add` is accepted while paused (the item waits in the queue and starts on resume), and `next(pid)` starts the head queue item at once, also while paused, but a budget or cap pause refuses it with the same `capHit()` message the arbiter-driven paths pause with.
  - `autoAdvance(agentId, report)` (a step with `arbiter: false`, called from `finish()` in `agents.ts`) runs `advance` itself for a clean verified report of an agent step (any target: a step, done, skip, a watch step with a REF line) and logs `pipeline_advanced {source: 'auto'}`; it declines on anything unclear, and the report then goes to the arbiter.
  - Escalation routing (`escalate.to`): with `user` the item escalation line is kept out of the arbiter-facing `pipeline_advance` result (the chat notice still reaches the user, and the panel and `overview()` carry `escalateTo` and the escalated items for the UI); with `both` both see it and the first resolve wins. `escalate.rules` routes by the report's SIGNATURE (first match wins; no match or no signature falls back to `escalate.to`), and a rule with `to: step:<name>` auto-heals instead: see the `heal` event above.
- **`src/agents/conflicts.ts`** - early conflict check, no SDK. Tests: `test/agents/conflicts.test.ts`, `e2e/agents/conflicts.spec.ts`, `e2e/agents/conflicts-idle.spec.ts`.
  - `baseRef()` (the main branch), `conflictPaths()` (`git merge-tree --write-tree --name-only --no-messages -z`: exit 1 is a conflict and its output names the paths; any other failure counts as no conflict) and `conflictsOf(repo, branch, others)` (the branch against the base and each other branch; a branch with no commits ahead of the base is skipped on both sides).
  - Needs git 2.38+; an older git logs one warning and finds nothing.
  - The git calls are async (they never block the event loop; `checkConflicts()` is awaited in `pump`, so the order of messages to the arbiter is unchanged), and one check has 10 s in total and skips the pairs left after that. Writes only unreferenced objects, which `git gc` prunes.
  - `checkConflicts()` in `agents.ts` runs it after a successful turn of an agent whose branch tip moved since the last check and that changed something since its spawn `base` (the gate's "no changes" test, see [HARNESS.md](HARNESS.md#gate); a read-only agent is never told, its branch only drifts behind the base), and tells the arbiter with a `[merge conflict ahead]` message (a `routed` event) once per pair and set of paths, naming only files the agent itself changed since `base`. It never stops, pauses or resolves anything.
  - Partner candidates are only live lanes (`laneLive` here, on the sweep's `idleSince` clock): working agents, or `idle`/`error` ones younger than `agentIdleTtlMinutes` (0, the knob off, keeps the old every-non-stopped filter), so a dead lane nobody will merge never costs the arbiter a turn.
- **`src/pipeline/pipeline-git.ts`** - the git steps of a pipeline on the project repo: `integrationBranch()`, `prepareIntegration()`, `branchTaken()` and `collect()` (see Workdirs, git worktrees, deleting and archiving). No `git merge`, no push, no branch delete.
- **`src/pipeline/pipeline-catalog.ts`** - the spec catalog: `<workspace data folder>/pipelines/<name>.yaml`, derived from the workspace data dir (`d.data()`), so no notes folder is needed and the config holds no paths.
  - `specFile()`/`resolveSpec()` turn a name `[a-z0-9-]{1,40}` or an absolute `.yaml` path into a file (a name without a data folder, or a catalog folder that links outside the workspace data folder, is an error; the file is read with `O_NOFOLLOW`, a plain file of at most 64 KB).
  - `listSpecs()` (cap 50, an invalid file is listed with its first error) and `pipelineCheck()`, which `jarvis pipeline-check` prints: `OK` plus warnings, or one error line per problem. File access only; parsing stays in `pipeline.ts`, so check and start use the same `parse()`.
- **`src/pipeline/pipeline-settings.ts`** - `$DATA/pipeline-settings.json`: the global enabled flag per pipeline spec ("Disabled everywhere", only `false` is stored). `globalEnabledOf(name)` gates every start path (the UI route and the agent tool both answer `<name> is disabled everywhere`); running pipelines of a turned-off spec keep running and pause and resume normally.
- **`src/pipeline/pipeline-overrides.ts`** - the per-workspace autoscale override layer: `pipeline-overrides.json` in the workspace data folder, one entry per spec name (a restart with a new pid keeps the overrides, two workspaces sharing a spec stay independent). The UI manage route and the arbiter tool `pipeline_pool` write it, never the spec yaml.
  - `readOverrides(file)` (cached per path, a missing or junk file is no overrides), `writeOverride` (merges a patch, writes only on change, tmp+rename, refuses an entry whose min is above its max, removes an empty entry) and `revertOverride` (clears the whole entry) are the store.
  - `normOverride` reads any JSON as a clean entry (junk fields fall back to absent, key order fixed so entries compare as strings, `tickEvery` is read as the alias of `every`).
  - `parseOverridePatch(b)` validates a manage payload with the spec schema's own bounds (every 60 to 86400, min and max 1 to `maxPool()`, onShrink and onGrow 0 or more, metrics a list of 1 to 10 `{name, actionRow}` entries, one collector twice only with two different actionRows, a body of only `pool` or `auto` is refused with a pointer to the `/pool` route).
  - `poolToolArgs(a)` routes a `pipeline_pool` call into the pool move, the auto hand-back and the manage body (`revert` goes alone).
  - `effectiveAutoscale(specSection, entry)` is the one rule the tick reads: the spec's values overridden key by key by the workspace entry (onShrink/onGrow default 1, every 300, min 1, max `maxPool()`).
- **`templates/pipelines/`** - user guide: [PIPELINES.md](PIPELINES.md).
  - `schema.json` (the spec field reference: every property has a title, a description and its allowed values), the example specs, `pipelines.example.json` (the template of a missing `$DATA/pipelines.json`) and `SKILL.md`, the short instructions of the agent that writes a spec (no field table; it points to `schema.json` and `jarvis pipeline-check`).
  - The arbiter prompt gives its path; `test/pipeline/pipeline-skill.test.ts` walks `schema.json` against `specFields()` and fails on a difference in either direction. Every schema change updates it.
- **`scripts/shots/*`** - shot tooling: the specs, configs and shell entries that retake the UI pngs (`npm run shots:*`, aliases in `package.json`, how-to in [SCREENSHOTS.md](SCREENSHOTS.md)). Not part of the gates.
- **`install.sh`, `scripts/package.sh`** - installer and release packaging; see [Release and install](#release-and-install).
- **`src/server/server.ts`** - HTTP server: serves the page, SSE stream, JSON command table; hosts the soft restart (`POST /api/restart`: drain, runner shutdown, listen-socket handoff to a new process, see Persistence and restart).
- **`src/panels/panels.ts`** - the panels seam: `createPanels(emit, last)` per workspace. Persists `panel` events only when a panel really changed, routes actions to handlers, holds the transient freshness (`panel_status`). Knows nothing of jobs, runner sources or open items (a test checks it).
- **`src/runners/runners.ts`** - the runners poller factory behind the `jobs` panel: the watch list (rebuilt from the panel's last `data.rows`), the poll loop (fast and slow runs, backoff; one round per runner source, each row applying the moment its own call resolves, a fresh bind polled at once while a round runs), validation of runner source output. No SDK: the panel API is injected. Two instances per workspace in `agents.ts`: `jobs` (the user's rows, the `jobs` panel) and `pipeJobs` (the pipeline's watch refs and check ids, in memory only, its timer and rows owned by the pipelines wiring; its sink just repaints the pipeline panels, whose payload joins the live rows).
  - `activeIn(name, ws?)` is the one gate: a runner source runs in a workspace only when it is not turned off everywhere and the workspace enables it.
  - `effectivePollS(row, manifest)` is the one poll period (row override, then the runner source override, then the manifest) and `jobs.retime(source)` recomputes the due times after an override change.
- **`src/runners/runner-process.ts`** - process half of a runner source: `buildEnv`, `buildArgv`, `runProcess` (timeout, last stderr line as error), `parseOutput` (the untrusted-output boundary), `runRunner`, `cancelArgv`/`runCancel`/`parseCancel` (the optional cancel command).
- **`src/runners/runner-check.ts`** - `jarvis runner-check` (`runnerCheck()`): validates a folder and runs it as the server would (a metric collector folder fails the manifest validation).
- **`src/runners/runner-sources.ts`** - runner source registry and rules: manifest validation, folder hash, location rules, staging, approve and reject (`runner-sources.json`, `runner-source-staging/`, `runner-source-old/`), `runnerSourcesDir()` (`paths.sourcesDir` of the runners config), `limits()` (`limits` of the runners config). `createRegistry` takes an optional per-kind hash strategy (runners hash the whole folder, metric collectors pin only the program file the manifest's command points at). No SDK.
- **`src/runners/runners-config.ts`** - the runners config.
  - `initRunnersConfig()` (called at the top of `server.ts`, before it listens) reads `$XDG_DATA_HOME/jarvis/runners.json` once, creates it from `templates/runner-source/runners.example.json` (atomic write, logs `runners config: created <path> with defaults`) when missing, validates it with `validateAgainst('config', ...)` and resolves it into a typed `RunnersConfig`.
  - A must-have fault (`version`, `enabled`, `paths.sourcesDir`, `limits.maxProcesses`, unparsable JSON, a non-object) prints the plain messages to stderr and exits with code 1; any other fault is one warning line in `server.log` and the schema default is used (`~/` expanded, `stateDir` default `<data>/runners`, `defaults` clamped into `limits`).
  - `getRunnersConfig()` is the getter for the rest of the code (it loads on first use); `queueTickS(type, manifestTickS)` gives `queues.<type>.tickS` over the manifest value (a UI override from `runner-settings.ts` wins over both); `setRunnersConfig()` and `resolveRunnersConfig()` are for tests (`test/setup-env.ts` sets low limits, `e2e/runners-config-file.ts` writes a `runners.json` into the data folder of a test server). Changes need a server restart.
- **`src/runners/runner-source-admin.ts`** - read side of approval: `runnerSourceList()` for `GET /api/runner-sources` (the answer also carries `limits`, the `minPollS`/`maxPollS` poll bounds of `runners.json` the dialog's Poll every check quotes) and `runnerSourceFiles()` (file texts of an approval card) and `runnerSourceDetails()` (manifest with masked env, state and hashes for the detail pane of the Runners dialog).
- **`src/runners/runner-manifest-parts.ts`** - manifest rules runner sources and metric collectors share (the name pattern and the config limits, plus the `clamp` and `isObj` helpers).
- **`src/runners/runner-settings.ts`** - `$DATA/runner-settings.json` (atomic write, only non-empty maps in the file, so the file keeps its shape): per runner source the queue tick override, the poll period override, the log retention and the global enabled flag.
  - Queue tick: `setQueueTickOverride` stores it and calls `queue.setTick`, applied on the next dispatch, no restart.
  - Poll period: `pollSOverrideOf` / `setPollSOverride`, the "Poll every" field; the tick of one runner is not here: it is `pollSOverride` in its row.
  - Log retention: `keepLogsOf` / `setKeepLogs`, 10, 50 or 200, default 50.
  - Global enabled flag: `globalEnabledOf` / `setGlobalEnabled`, only `false` is stored ("Disabled everywhere"), checked live by `activeIn()` in `runners.ts`.
  - `applyRunnerSettings(queue)` applies the stored ticks once when `createJobs` gets the server-wide queue; `effectiveQueueTickS()` = override, else `queues.<type>.tickS`, else the manifest value (`defaults.queueTickS` when the manifest has none).
  - `queueTickProblem()` and `pollSProblem()` check a value against the schema 1 property (`queueTickS`, `pollS`) and, for `pollS`, `limits.minPollS`..`maxPollS`; they return a plain message.
- **`src/runners/runner-source-edit.ts`** - the manifest edit of the Runners dialog (the optional display `label`): `editRunnerSourceConfig()` rewrites `manifest.json` atomically, re-validates it and re-pins the approval at the new hash, so an approved source stays approved; an unapproved folder stays unapproved and a source that changed out-of-band is refused. Mirrors `metric-collector-edit.ts`; wired as `PATCH /api/runner-sources/config`.
- **`src/runners/runner-queue.ts`** - one request queue per runner type (runner source name), shared by every workspace: `createRunnerQueue()` (injectable clock for tests), `runnerQueue()` (the server-wide one).
  - One entry is dispatched per tick (the first at once, then every tick; tick = UI override via `setTick`, else `queues.<type>.tickS`, else the manifest `queueTickS`). Kinds `fast`, `slow`, `signal`, `start`.
  - `enqueue()` returns false (and logs `skip-duplicate`) when the runner already waits with that kind; `request()` wraps a function and resolves `{ran:false}` for a duplicate or a removed runner; `removeRunner(runnerId)` drops waiting entries.
  - `fast` and `slow` entries are also capped by `limits.maxProcesses` running at once.
- **`src/runners/runner-daemon.ts`** - process side of daemon runners.
  - `spawnDaemon` (own process group via `detached`, stdout and stderr to `<stateDir>/<runnerId>/stderr.log`, `O_EXCL` `lock` file, `pid` file, env `JARVIS_RUNNER_ID`, `JARVIS_RUNNER_STATUS_FILE`, `JARVIS_RUNNER_SCHEMA`), `proc.json` (pid, start time from `/proc/<pid>/stat`, argv, type and workspace, written at spawn).
  - `daemonUp` (`kill(pid, 0)` plus the recorded start time; the cmdline is not compared), `daemonsOfType` (finds daemons by their records), `killDaemon` (SIGTERM to the group, SIGKILL after `limits.killGraceS`, pid removed unless a recorded daemon is still alive).
  - `capLog` (log cut to its newest half at `limits.maxLogBytes`, also on every supervisor tick), `statusStamp` and `readStatus` (the status file the daemon writes atomically; refused above `limits.maxOutputBytes`). `runningDaemons` counts toward `limits.maxDaemons`.
- **`src/runners/runner-log.ts`** - one `runner <event> key=value` line per queue event (enqueue, skip-duplicate, drop, tick, dispatch with `wait_ms` and argv, exit with `code` and `duration_ms`, timeout, cancel, signal, start, reattach) through `logLine`; `log.dispatch: false` writes none. The env is never logged; argv entries from `env.pass` names or starting with a `log.redactArgPrefixes` entry are written as `***`.
- **`src/runners/runner-runs.ts`** - run logs: one run = one job (one `runnerId`) from the watch start until its row ends or is unwatched. Test: `test/runners/runner-runs.test.ts`.
  - Files under `<stateDir>/<runner source name>/runs/`: `<runId>.log` (`HH:MM:SS` + text lines, the run id is `<jobId>-<startMs>` sanitised to `[a-z0-9._-]`, at most 80 characters) and `index.json` (newest first, temp file and rename).
  - Lines: the start, the settings (poll every, timeout), per oneshot tick the redacted argv, the answer row (pretty, at most 40 lines), each stderr line and the outcome (`tick ok, state <s>` / `tick failed: <error>` / `tick skipped` when the queue dropped the request), state changes, cancel requests, the end line; daemon stderr lines are tailed from `stderr.log` into the current run.
  - Every line goes through `redactLine(text, secrets)`: the env values of the runner (at least 6 characters, the `{id}` forms of `env.set` per job id included) and the common secret shapes become `••••`.
  - Caps: 256 KB per run file (cut to the newest half on a line boundary with a marker line), `keepLogsOf` runs (10, 50, 200) and 5 MB per source folder (`prune()` after each run end and `pruneAllRuns()` at server start, which first closes the runs a crash left open as ended-unknown). Writes are append-only and synchronous; a write error logs one warning per source per hour. A source named like a daemon state folder (16 hex chars) gets no logs.
  - Reads for the API: `runsOf(source, ws?)` and `runLog(source, runId, from?)` (from byte offset `from`, default the last 256 KB; `runId` must match its pattern and be in the index).
- **`src/metric-collectors/`** - metric collectors, see [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md).
  - `metric-collector-manifest.ts`: manifest validated against `templates/metric-collector/schema.json`.
  - `metric-collector-output.ts`: `parseMetrics`, the untrusted-output boundary.
  - `metric-collector-store.ts`: sample log: append, safe-rewrite prune, `downsample`.
  - `metric-collectors.ts`: `createMetricCollectorsHub` one poller per server, `createMetricCollectors` the per-workspace sink: state machine, panel, restore; the sample history is one shared `History` per log file.
  - `metric-collector-sources.ts`: the registry, the shared `createRegistry`/`loadSource` of runners with collector paths and the script-pin hash strategy.
  - `metric-collectors-config.ts`: `metric-collectors.json`, validated at server start.
  - `metric-collectors-ui.ts`: the panel layout per workspace, `metrics-ui.json`.
  - `metric-collector-settings.ts`: `$DATA/metric-collector-settings.json`: the per-metric show mode and the Runs tri-state (Everywhere `true` / Per workspace absent / Nowhere `false`), read live by `activeIn()`.
  - `metric-collector-admin.ts`: read side of the dialog.
  - `metric-collector-edit.ts`: the config edit of the dialog: rewrites `manifest.json` atomically, the approval pin is the script hash and never moves, `PATCH /api/metric-collectors/config`.
  - `metric-collector-seed.ts`: seeds the bundled `host-metrics` collector at server start, `seedBundledCollectors()`.
  - `metric-collector-check.ts`: `metric-collector-check`.
  - `metric-collectors-wiring.ts`: prompt, tool names, approval note.
  - `host-load.ts`: `hostLoad()`, the everyone `host_load` tool's read of the hub's last good poll of the `host-metrics` collector.
- **`src/runners/runners-wiring.ts`** - pure jobs wiring: `JOBS_RULES` and the offer text with their gating, the arbiter's tool names, the batched `[runners]` message (`jobsMessage()`).
- **`plugins/jarvis-skills/`** - the arbiter's local plugin (`.claude-plugin/plugin.json`, `skills/<name>/SKILL.md`): `notes`, `runner-offer`, `workspace-intercom`, `pipeline`, `memory`. Loaded by the arbiter only, with the `Skill` tool; the prompts keep a one-line trigger per skill.
- **`templates/runner-source/`** - `SKILL.md` for the agent that builds a runner source (contract, steps, pitfalls), a skeleton program, `manifest.example.json` and `examples/` (runnable `http-up`, `json-file`, `github-prs`; `runner-check` commands in `examples/README.md`). Offered to the arbiter only with a notes folder (see Panels, jobs and open items).
- **`src/voice/voice.ts`, `src/voice/voice-vocab.ts`, `voice/`** - optional voice input: server-side capture, the mute, the Python sidecar and the vocabulary file, all in [VOICE.md](VOICE.md). Imported only when `JARVIS_VOICE` is on.
- **`public/index.html`, `public/css/`, `public/js/`** - the whole UI: markup, one stylesheet per concern and native ES modules (entry `js/main.js`), served as they are by `server.ts` (`/`, `/css/*.css`, `/js/**/*.js`; ETag, `no-cache`, `nosniff`; anything else 404). No framework, no bundler, no build.
- **`src/agents/pins.ts`** - pins: the user's saved messages, one list per project plus a global list for workspaces without a project. Pure Node, no SDK, no import of `agents.ts`; read at each call, written through a temp file and rename. Test: `test/agents/pins.test.ts`.
  - API: `readPins(key?)`, `addPin(key, ...)`, `updatePin(key, id, ...)`, `deletePin(key, id)`, `reorderPins(key, ids, sides?)`; `key` is `normPath(project)`, `undefined` is the global list; the server resolves it in `pinScope(ws)`.
  - Limits: 12 pins per list, text 1..4000 characters, label up to 40, all trimmed; a refused value is a 400 and an unknown id a 404 (the error's `status`).
  - On read, entries without an id or text, with text over 4000 characters or with a repeated id are dropped, a label over 40 characters is cut to 40 and only the first 12 entries of a list show (the rest stay in the file); the file is not changed by a read.
  - A change rewrites only the list it touches: the file is read as raw JSON, so other lists (also over the limits) and unknown fields stay as they are; a file with `version` above 2 is never rewritten, the change is refused with 409.
  - File shape `{version: 2, pins: [global], projects: {"<normPath(project)>": [pins]}}`; a `{version: 1, pins}` file reads as the global list with no projects and is written as version 2 by the next change; a new project starts empty (nothing is copied from the global list). A corrupt file reads as empty and is renamed to `pins.json.bad-<ms>` before the next change writes a new one.
- **`bin/jarvis.mjs`** - CLI launcher: `jarvis [start|stop|restart|status|logs]`. Runs the server detached and opens the browser.
  - `restart` with the server up calls `POST /api/restart` (the soft restart, see Persistence and restart) and falls back to stop + start when the server is down or too old for the route.
  - `jarvis runner-check <folder> <id>` validates a runner source and runs it as the server would; it needs no server and exits 1 on any failure.
  - `jarvis metric-collector-check <folder>` does the same for a metric collector (no ids).
  - `jarvis pipeline-check <file|name> [--data <dir>]` validates a pipeline spec with the parser of `pipeline_start` (`--data` is the workspace data folder whose `pipelines/` subdir holds the named specs); it needs no server and exits 0 valid, 1 invalid or unreadable, 2 usage.
- **`e2e/`** - Playwright specs in feature subfolders (`server/`, `agents/`, `runners/`, `metric-collectors/`, `pipeline/`, `notes/`, `panels/`, `voice/`), and at the root the shared `helpers.ts`, `fake-runner-source/` (the deterministic runner source (oneshot and daemon) of the runner specs), `fake-sdk.ts` (the scripted stand-in for the SDK) and the voice stand-ins (see [VOICE.md](VOICE.md#files)) (see [Running and checking](#running-and-checking)).
- **`test/`** - unit tests (`npm test`) in the same feature subfolders as `src/` (`server/`, `agents/`, `runners/`, `metric-collectors/`, `pipeline/`, `notes/`, `panels/`, `voice/`, `telegram/`); `token-report.test.ts` and `fake-throw-sdk.ts` stay at the root. `setup-env.ts` is preloaded by `npm test` (`node --import`): it drops every `JARVIS_*` variable of the calling shell and sets the suite defaults, so a test that needs a value sets it itself.
- **`src/telegram/telegram-bridge.ts`** - optional Telegram bot bridge, off by default and started as a child process by `server.ts` when `JARVIS_TELEGRAM` is on (see [Telegram bridge](#telegram-bridge)).
- **`src/telegram/telegram-autostart.ts`** - `startTelegram`, which `server.ts` calls to run the bridge as a child process.
- **`docs/`** - the documentation set; `.github/workflows/wiki.yml` publishes `README.md` and `docs/` to the GitHub wiki (generated pages, edit them here).
  - `ARCHITECTURE.md` (this file: how Jarvis is built), `USAGE.md` (the usage guide), `CONNECTIONS.md` (connections, models and squads), `RUNNERS.md` (the runner source contract), `METRIC-COLLECTORS.md` (the metric collector contract), `PIPELINES.md` (pipelines), `HARNESS.md` (the agent harness: session limits, verdict, gate), `FORMAT-CHANGES.md` (format versions and migrations), `VOICE.md` (voice input), `NOTES.md` (the notes folder), `TELEGRAM.md` (the Telegram bridge), `SCREENSHOTS.md` (the screenshot specs and workflow) and the README screenshots.
- **`tsconfig.json`** - type check only (`noEmit`). Node runs `.ts` directly.
- **`tsconfig.ui.json`, `ui-dom.d.ts`, `biome.jsonc`** - UI checks, both part of `npm run check`.
  - `npm run check:ui` runs tsc with `checkJs` (not strict) over `public/js`; `ui-dom.d.ts` loosens `Element`/`EventTarget` so event targets and `querySelector` results need no casts.
  - `npm run lint` runs Biome (lint only, no formatter) over `public/js` and `public/css`: unused or undeclared names (a missing import fails), duplicate CSS properties and selectors, unknown CSS properties. Rules that fight the code style are off in `biome.jsonc`, each with a reason.

Inside `src/agents/agents.ts`, top to bottom:

1. Types `Status`, `Agent`, `WorkspaceMeta`.
2. Constants live where they are used: `DATA`, `MAX_DEPTH`, `MAIL_CAP` and `BUDGET_ALERT_USD` in `agents.ts`, `REPORT_CAP` in `agents-prompts.ts`, `ALERT_FALLBACK_TOKENS` in `reset.ts`; the effort vocabulary `EFFORTS` is low, medium, high.
3. `userSettings()` and `userPlugins()`: what agents take from `~/.claude`.
   - The arbiter also loads the repo's own local plugin `plugins/jarvis-skills/` (`.claude-plugin/plugin.json`, `skills/<name>/SKILL.md`), passed in `plugins` as `SKILLS_PLUGIN` with a path resolved from the install dir like `templates/`: nothing is copied to `~/.claude`, and `Skill` is in the arbiter's `allowedTools`; team agents do not load it.
   - The arbiter prompt keeps hard rules and a one-line trigger per skill (invoked as `jarvis-skills:<name>`): `notes` (open items, journal, CLAUDE.md and size rules of the notes folder), `runner-offer` (offering a runner source), `workspace-intercom` (messages between workspaces), `pipeline` (suggest, start, route, pause, stop and resume a pipeline, answer its escalations), `memory` (what to promote into agent memory and when to close a task memory folder).
   - Counsel (an independent second opinion) and git housekeeping are no skills: the arbiter sends them to the `counsel` and `git-ops` logists of its squad with `send_to_agent` when they exist, with fallbacks (a one-shot `advisor` role agent stopped after its report; a dedicated spawned agent). Both logists are built-in templates (`src/agents/logist-templates.ts`, shipped to the UI in the `GET /api/squads` payload as `logistTemplates`).
   - The skill listing is paid every turn (about 800 characters) and the prompts stay short; the saving is mostly with a notes folder.
   - To move a procedure out of a prompt: add `plugins/jarvis-skills/skills/<name>/SKILL.md`, leave a trigger line. The plugin test in `test/agents/prompts.test.ts` takes the skill names from the `jarvis-skills:<name>` triggers in the prompts and checks each has a `SKILL.md`; keep each `description` to the minimum that triggers (the listing is paid every turn), and keep skills generic: no rule of one repo or one user. `e2e/agents/skills-plugin.spec.ts` checks that only the arbiter gets the plugin and `Skill`.
4. `inbox()`: an async iterable queue that feeds user messages into a long-lived SDK `query()`.
5. `makeWorkdir()`: creates a git worktree (seeded with hardlink copies of the repo's dependency folders) or a plain dir.
6. System prompts: `ARBITER_PROMPT`, `LEAD_PROMPT`, `BOARD_PROMPT` (in `agents-prompts.ts`; the role list of the spawn tool is built by `roleLines()` in `agents-roles.ts`).
7. `createWorkspace(meta)`: a closure with all per-workspace state and functions (`emit`, `restore`, `session`, `pump`, `deliver`, `spawnAgent`, `deleteAgent`, `configure`, `stopAgent`, the logist hooks `spawnLogist`/`sendLogist`/`stopLogist`, MCP tools, archive support).
8. Workspace registry: `addWorkspace` (with `squadId`), `renameWorkspace`, `setWorkspaceNotes`, `setWorkspaceSquad`, `setWorkspaceMembers`, `archiveWorkspace`, `restoreWorkspace`, `listArchived`, `archivedInfo`, `deleteArchived`, `loadWorkspaces`.
9. The logist registry (`createLogists` of `src/agents/logists.ts`) and the two 30 s idle sweeps: the logists' (squad-file TTL) and the regular agents' (`agentIdleTtlMinutes` in the squads store, see Idle-TTL sweep).

## Running and checking

```bash
npm install
npm start          # server in the foreground on http://127.0.0.1:7777
npm run check      # tsc, then check:ui (tsc over public/js) and lint (Biome over public/js and public/css)
npm test           # node:test, unit tests in test/ (no SDK, no network)
npm run e2e        # Playwright browser tests in e2e/ (the runner drops the shell's JARVIS_* variables, except JARVIS_TMP_ROOT), in parallel; every worker has its own server on port 7798 + 17 * worker index (override the base: `E2E_PORT=7810 npm run e2e`, so parallel runs and worktrees do not clash) with a throwaway data dir each. Workers: 12 by default, 2 when `CI` is set; `E2E_WORKERS=n` overrides (1-12; a larger `--workers` than the servers started fails with an error, so set `E2E_WORKERS` instead)
```

The e2e server runs with `JARVIS_FAKE_SDK=e2e/fake-sdk.ts`: `src/agents/agents.ts` then imports `query()` from that module instead of the SDK, so agent sessions cost nothing and need no network. The fake treats each incoming message as a script, one command per line; other lines (board notes, reports) are ignored. The fake trims each line, so an indented line of an intercom message still runs as a command: the intercom indentation tests do not show that indented text is inert, the real model just sees it as part of one message:

| Command | What the fake does |
|---------|--------------------|
| `say <text>` | assistant text; when the server sets `includePartialMessages` (it does), first streamed word by word as `stream_event` text deltas |
| `pace <ms>` | pause after each text delta of the later `say` lines, so a spec can watch the stream |
| `sleep <ms>` | keeps the turn running |
| `write <path> <content>` | `Write` tool: really writes the file, relative to the session cwd |
| `bash <command>` | `Bash` tool: really runs the command in the session cwd |
| `bg <command>` | `Bash` tool with `run_in_background: true`: an immediate `tool_result` names the task id (`bg-1`, `bg-2`, ...); the command does not run |
| `bashoutput <id>` | `BashOutput` tool: returns the scripted output of that task id |
| `bgwake <ms> <script>` | after this turn's result a `system/task_notification` (completed, the last `bg` task) is emitted and `<ms>` later the wake turn it causes runs, in the same shape as `later` |
| `tool <mcp tool> <json>` | calls an in-process MCP tool, e.g. `tool mcp__jarvis__spawn_agent {...}` |
| `perm <tool> <json>` | calls `options.canUseTool` as the real SDK does for a call it cannot decide (in any permission mode), waits for the UI's answer, then says `allow <updated input as JSON>` or `deny <message>`; runs nothing. Every scripted tool call (`write`, `bash`, `bg`, `bashoutput`, `tool`, `perm`) first runs the Options `PreToolUse` hooks, as the real SDK does before the permission pipeline in every mode: the other tool commands model what auto mode allows without asking `canUseTool`, and a hook deny ends the call (an error `tool_result` with the reason and a `deny <reason>` say, nothing runs) |
| `usage <tokens>` | the later assistant messages report this many input tokens (the server sums input, cache creation and cache reads for the context alert) |
| `slowinterrupt <ms>` | the result of an interrupted turn takes this long, so a spec can send a message before it arrives |
| `cost <usd>` | the result reports this `total_cost_usd` (for the budget alert); a session resumed by its id continues from the last total saved for that id, as the real SDK does from its transcript |
| `apierror <code> [text]` | an assistant message with this SDK error code (`authentication_failed`, `unknown`, ...) and text, then an `is_error` result: the failed API call that moves the status dot |
| `apithrow <code>` | an assistant message with this SDK error code, then the query throws an unclassifiable error: the status dot must follow the typed code |
| `subapierror <code>` | an assistant message with this SDK error code from a sub-agent (`parent_tool_use_id` set); the turn goes on, and the status dot must not change |
| `fail <subtype>` | ends the turn with an error result, e.g. `fail error_during_execution`; the session lives on |
| `echo` | says the whole message as received, board notes and intercom prefix included; a message containing `[context reset]` (the seed) is echoed without that line |
| `window <tokens>` | the context window `getContextUsage` reports (default 200000), so the reset bounds can be tested |
| `rmodel <id>` | the assistant messages and the init line report this model id instead of `claude-fake`, e.g. a suffixed runtime id like `claude-fake[1m]` |
| `trailing` | a `session_state_changed` idle message follows this turn's result, as the CLI sends with state events on |
| `fold` | the sends that wait now run inside this turn: one result for several sends |
| `later <ms> <script>` | a turn nobody sent starts after `ms` (the real SDK does this for a background task), so a result comes without a push; it opens with a `system/status` `requesting` message and its first stream message follows 1500 ms later |
| `savedelay <ms> [fold]` | later turns that carry the save-notes request last `ms`; with `fold`, sends that arrive meanwhile run inside it |
| `savefail <subtype>` | later turns that carry the save-notes request end with this error result; `off` clears it |
| `resetusage <tokens>` | the turn on a reset seed starts with this many tokens; shared by all sessions of the process, `0` switches it off |
| `result` | says the text of the last `tool` command's result, error text included |
| `option <name>` | says `<name>=<that query option as JSON>`, e.g. `option resume` |
| `/compact` (the whole message) | a `compact_boundary`, then an empty success result. Every other turn adds 30k tokens of context; `getContextUsage` reports the pre-compact size for `summary` (as the real SDK, which reads the last response's usage) and the compacted size for `full` |

Messages come in the real order (system init, per tool an assistant tool_use, the tool runs, a user tool_result, then the result). MCP tools are called on the `jarvis` server from `options.mcpServers` through an `@modelcontextprotocol/sdk` client over an in-memory transport, so their input validation runs as in the real SDK. The fake is typed against the SDK (`typeof query`, `SDKMessage`) and `npm run check` covers `e2e/`, so a change in the SDK's message shapes fails the type check. The fake keeps no conversation: a resumed session only gets `resume` set. A spec that restarts the server (`e2e/agents/resume.spec.ts`) starts its own on port `PORT + 1000` (8798 for worker 0 with the default e2e port; `PORT` is the worker's, so workers never clash) with its own data dir and kills it after the test, so the shared server is never touched.

The metric collectors specs (`e2e/metric-collectors/`) use a fake collector, `e2e/fake-metric-collector/`: it prints `$FAKE_METRICS_DIR/out.json`, or fails with `mode` `exit`, `badjson` or `nometrics` (helpers `fakeMetricCollector()`, `metricsWorkspace()`, `metricsUiOn()`, `metricsBlock()` in `e2e/helpers.ts`; a spec limits its workspace to its own collector with `PATCH /api/metric-collectors/enabled`). The runner specs use a fake runner source, `e2e/fake-runner-source/` (`manifest.json`, `fake.ts`, oneshot and daemon). `playwright.config.ts` gives each server a throwaway runner sources folder (`RUNNER_SOURCES_DIR`) and a `runners.json` with low limits in its throwaway data dir (`writeRunnersConfig()` in `e2e/runners-config-file.ts`, called from `e2e/prepare-data.ts`), so polls run every second. `writeCollectorConfig()` in the same file writes the `metric-collectors.json` and the `metric-collectors` sources folder of the test server, `writePipelinesConfig()` writes its `pipelines.json`, and `writeServerConfigs()` writes both configs into the data dir of a server a spec spawns on its own: without them the server creates the files from the templates, whose `paths.sourcesDir` is the real home. A spec installs the runner source into that folder and approves it through the real routes (`POST /api/runner-sources/approve`, or a `propose_runner_source` call first). The fake prints, for each id, the row stored in `$FAKE_JOBS_DIR/<id>.json` (a spec changes a job by writing that file; an id without a file is `running`); `--fields cost` prints only `id` and `costUsd`; `--cancel <id>` answers like a cancel command and records the id in `cancelled.log`; as a daemon it writes its status at start and on every `SIGUSR1` and logs each start and signal in `<id>.daemon.log`. Id prefixes pick a failure: `fail-` exits 1 with a stderr line (unless the spec wrote a row file for the id, then only the stderr line is printed), `hang-` sleeps past the timeout, `v2-` prints schema 2, `extra-` adds fields Jarvis must ignore, `leak-` prints the `API_TOKEN` env value to stderr (the run log must redact it). While `$FAKE_JOBS_DIR/.hold` exists a call waits (1.5 s at most), so one poll can see several changes.

Requirements: Node 24+ (runs TypeScript by type stripping, so only erasable syntax is allowed: no `enum`, no `namespace`, no parameter properties; `tsconfig.json` enforces this with `erasableSyntaxOnly`). Git is needed for worktrees.

To try changes without touching your real data, point the data dir and port elsewhere:

```bash
XDG_DATA_HOME=/tmp/jarvis-dev PORT=7799 npm start
```

## Release and install

Releases are manual tags `v*`; the tag must equal the `package.json` version. `.github/workflows/release.yml` has two jobs. `build` (read-only token, `persist-credentials: false`) checks the tag, runs `npm ci`, `npm run check` and `npm test` (not e2e: it ran on main), builds the assets with `scripts/package.sh dist`, checks `sha256sum -c SHA256SUMS` and uploads them as an artifact. `publish` (the only job with `contents: write`, runs no repo code) downloads the artifact and runs `gh release create` (a tag with `-`, such as `vX.Y.Z-rc1`, is a prerelease, which `releases/latest` skips). Assets: `jarvis-v<version>.tar.gz`, `install.sh`, `SHA256SUMS` (lists both files).

- **Tarball.** `scripts/package.sh <outdir> [version]` is the only place that lists what ships: `git archive HEAD` with a top folder `jarvis-<version>/` minus `e2e/`, `test/`, `.github/`, `playwright.config.ts` and `docs/screenshots/`, plus a `VERSION` file. No `node_modules`: the Agent SDK has a platform binary, so `install.sh` runs `npm ci --omit=dev` on the target. The app cannot live under `node_modules` either: Node does not strip types there.
- **`install.sh`** (POSIX sh). Safety first:
  - The whole body is in `main`, called on the last line, so a cut-off `curl | sh` runs nothing; `--help` works piped. It never touches the data dir (`~/.local/share/jarvis`) or the config dir (`~/.config/jarvis`), never uses sudo.
  - Before it fetches anything it checks node 24+, git, npm, tar and a sha256 tool (`claude` only warns).
- Install flow:
  - Reads `SHA256SUMS` to learn the tarball name, verifies the checksum, unpacks and runs `npm ci` in a staging dir inside the prefix, moves it to `<prefix>/<version>/` and flips `<prefix>/current`.
  - Then `~/.local/bin/jarvis` -> `<prefix>/current/bin/jarvis.mjs`. An existing version dir with `.installed` is kept. It refuses a launcher that is a regular file and replaces a link; a relative launcher link target is an error naming the link.
  - After the switch only the new version and the one `current` pointed to before (the `<prefix>/previous` link, for rollback) stay; other finished version dirs (`N.N.N*` with `.installed`) are removed, nothing else in the prefix. Each version keeps its own `node_modules`, hence only two are kept.
  - A running server executes from `<prefix>/<version>`, not from `current`, so when the pid in `<data>/jarvis/server.pid` is alive nothing is removed and the installer says to `jarvis restart` and run it again.
- Prefix rules:
  - The prefix is `JARVIS_PREFIX`, else the one the launcher link points into (so a re-run and a future uninstall find the real install), else `~/.local/lib/jarvis`.
  - The prefix is refused when it has a `.` or `..` component, is `$HOME`, or equals, holds or sits inside the data or config dir; it may not be the home folder or the data or config dir, or inside or above them.
  - Paths are compared as written and as physical paths (symlinks resolved), for the default dirs and for `XDG_DATA_HOME`/`XDG_CONFIG_HOME`; relative paths are made absolute before comparing.
  - `XDG_DATA_HOME` is also read from the env file Jarvis reads (`JARVIS_ENV_FILE`, else `<XDG_CONFIG_HOME or ~/.config>/jarvis/env`) using node's own `parseEnv`, never sourced; the same data dir gives the `server.pid` path.
  - Pruning runs inside one quoted glob loop over `<prefix>/N.N.N*`, never over a joined list, so spaces and glob characters in the prefix are safe.
- Settings: `JARVIS_VERSION`, `JARVIS_PREFIX`, `JARVIS_BASE_URL` (`https://` or `file://`, for tests and mirrors), `--dry-run`. `JARVIS_VERSION`, when set, must equal the version in `SHA256SUMS`.
- **Voice** is optional and the user's choice:
  - `--voice`/`--no-voice` or `JARVIS_INSTALL_VOICE=yes|no` win; else it asks on `/dev/tty` (stdin is the script under `curl | sh`), and without a terminal it skips and prints `jarvis voice-setup`.
  - A venv that already imports faster-whisper is kept without a question. Setup runs `voice/setup.sh` with `JARVIS_VOICE_VENV=<prefix>/voice-venv` (outside the version dirs, never pruned); a failure only warns. `JARVIS_VOICE_SETUP_CMD` replaces the script in tests.
  - `src/voice/voice.ts` `voicePython` looks for the venv: `JARVIS_VOICE_PYTHON`, `<app>/voice/.venv`, `<prefix>/voice-venv` (only when the app has `.installed`), `python3`.
- **Test.** `test/server/installer.test.ts` (part of `npm test`) runs `package.sh`, then installs from `file://` into a temp HOME and prefix: status, start on a throwaway port, re-run, new version, tampered checksum, old or missing node (a stub `node` on PATH), pruning to two versions, refused prefixes, a version mismatch, `--dry-run`. It needs an npm cache with the production dependencies (`npm ci` fills it; `prefer_offline`, so the network is the fallback). Not covered: a real download from GitHub and macOS.
- **Cut a release.** On main with a green CI: `npm version X.Y.Z --no-git-tag-version` (changes `package.json` and the lockfile), commit, `git tag vX.Y.Z`, `git push origin main vX.Y.Z`. Check the release page and try `curl -fsSL .../releases/latest/download/install.sh | sh -s -- --dry-run`. A bad release: delete the release and tag, fix, tag again with a new version.

## Runtime model

### Agent

```ts
type Agent = {
  id: string;            // 'arbiter' or '<name>-<time><seq>', also the worktree dir and branch suffix
  name: string;
  task: string;          // first message it was given
  cwd: string;
  status: 'running' | 'idle' | 'waiting' | 'error' | 'stopped';
  lastText: string;      // last assistant text block, used by read_agent
  costUsd: number;       // cumulative across sessions and restarts
  parentId?: string;     // undefined only for the arbiter
  lead?: boolean;        // the arbiter spawned it with lead=true: it has team tools. Logs without the field count as true
  model?: string;        // a model id of the connection of its role, or a login name; unset = role or squad default
  effort?: EffortLevel;  // low, medium or high; unset = role default
  runtimeModel?: string; // what the SDK session reports, e.g. claude-opus-5-5
  repo?: string;         // set when cwd is a git worktree of this repo
  sessionId?: string;    // SDK session id, used for resume
  context?: { tokens: number; max: number; window: number; cap: number; soft: number }; // context window use after the last turn: max what the session reported, window the model entry's contextWindow (else max), cap the reset hard bound, soft its soft bound (the header colours)
};
```

`status` meanings: `running` = a turn is in progress; `idle` = finished its turn, session may be alive; `waiting` = blocked on a permission prompt in the UI; `error` = the turn or session failed; `stopped` = aborted by the user or the session ended.

**Idle-TTL sweep.**

- An agent left idle holds a live claude subprocess with open TLS connections, worth nothing once the prompt-cache window (1 h) has passed.
- Every 30 s each workspace stops its regular agents that have been `idle` or `error` longer than `agentIdleTtlMinutes` in the squads store (`$DATA/squads.json`; default 90, so past the cache window; `0` turns the sweep off; junk or out of range falls back to the default; read live each round through `readStore`, no restart needed), through the plain `stopAgent` (the selection is `idleToStop` in `src/agents/idle-ttl.ts`), and logs one line per stop.
- One round stops at most `MAX_STOPS_PER_TICK` (20) agents across all workspaces (oldest idle first, ties by id; workspaces drain in map order), so a big backlog drains over several ticks without lagging the event loop with synchronous stops; a workspace being archived is skipped (detach's `error` flips stamp the idle clock, a stop would race its worktree removals).
- The idle clock starts when the status becomes `idle` or `error` and is in memory only; at boot `restore()` seeds it from the `at` of the agent's last logged `idle`/`error` status event, so a restart keeps the true age and the sweep stops restored stale agents within a tick or two instead of after a full TTL (an agent that was working at shutdown has no such event and keeps the boot time).
- The conflict watcher's live-lane filter (`laneLive`, see `src/agents/conflicts.ts`) reads the same clock and the same knob.
- Never selected: the arbiter, logists (they have their own squad-file TTL, `logistIdleTtlMinutes`), pipeline pool agents (`pipelines.managed()`) and any agent with a child that is not `stopped` (stopping a parent drops the reports its children still owe it); `running`, `waiting` and `stopped` agents are never swept either.
- Stopping is safe: `stopAgent` keeps `sessionId`, the next `send_to_agent` resumes the transcript, and `tidy` frees only clean worktrees.
- One thing does not survive: a stop kills the session's background commands (SDK background tasks started with Bash `run_in_background`), which is why the `BACKGROUND_RUN_RULES` prompt rule tells agents to finish or TaskStop their own background commands before they park and to keep polling anything longer (see Roles and tools).
- Tests: `test/agents/idle-ttl.test.ts`, `test/agents/idle-sweep.test.ts`, `e2e/agents/idle-ttl.spec.ts`.

### Sessions

`session(a)` lazily starts one SDK `query()` per agent with an `inbox()` as its prompt stream, so the session lives across many turns. `deliver(a, text)` pushes a message into that inbox, first prepending any unseen board notes. `pump(a, q)` consumes SDK messages and turns them into events:

| SDK message | Event(s) |
|-------------|----------|
| `stream_event` text delta (top level only) | `delta` |
| `system/init` | `session` (new session id), `runtime` (actual model) |
| `assistant` text block | `text` |
| `assistant` tool_use block | `tool` (with the block's `toolUseId`) |
| `user` tool_result block | `tool_done` (wall ms from the matching `tool_use`; a result with no known start is dropped) |
| `system/compact_boundary` | `compacted` |
| `result` | `status`, `result` (with cumulative cost and the turn's token `usage`: input, output, cacheRead, cacheCreate), then a capped report `routed` to the parent (skipped for a `/compact` turn, and deferred while the agent has working sub-agents, see Roles and tools), then `context` from `q.getContextUsage()` (with `categories`, `{tokens, kind}` per category such as `system_prompt`, `memory_files`, `skills`, `mcp_tools_deferred`); during the turn every top-level assistant message also emits a live-only `context` with its usage (persist: null, never in the log) |
| any other `system` frame (`task_notification` of an ended SDK background task, hook updates, `session_state_changed` idle) | no event: the pump knows no branch for it and drops it; the wake turn such a notification causes is a normal turn, so it opens with `system/status` requesting and its messages are handled like any turn's |

SDK options per session:

- `cwd`, `settingSources: ['project', 'local']`, `settings` (only `apiKeyHelper`, `env`, `model`, `attribution`, `includeCoAuthoredBy` from `~/.claude/settings.json`, plus `crossSessionInbound: 'refuse'`), `plugins` (the `plugins` list of the squads file), `permissionMode` (default `auto`), `hooks` (the `PreToolUse` anti-sleep hook below), `canUseTool` (turns undecided calls into `ask` permission prompts, a pane of the Questions dialog), `resume: sessionId`.
- `pathToClaudeCodeExecutable` (the `claudePath` field of `connections.json`; see [CONNECTIONS.md](CONNECTIONS.md)), `mcpServersDelivery` (`initialize`, MCP config over stdin; `argv` when `claudePath` names a binary, which may be older), plus `agentOptions(a)` for the title, MCP servers, allowed tools and the system prompt append.
- Every session also passes `autoMemoryEnabled: true` and `autoMemoryDirectory` of its resolved memory tier (see Agent memory), unset entirely when `JARVIS_MEMORY=0`; the short-lived probes (`askQuick`, `probeSquad`) pass `autoMemoryEnabled: false`.
- Write and Edit into foreign memory dirs (every memory dir except the session's own resolved tier, including its own workspace folder when it resolves to the task or project tier) are denied by settings deny rules plus the live `canUseTool` guard; a Bash write into them is a documented accepted gap.
- A live `PreToolUse` hook (`sleepHooks` in `sleep-guard.ts`) denies a foreground Bash command that unconditionally sleeps longer than 30 seconds: the hook fires before the permission pipeline in every mode (in `auto` the SDK calls `canUseTool` only for calls its classifier cannot decide, and a blind sleep is classifiable-safe) and for sub-agents too; the harness re-invokes the session when a background command or sub-agent finishes, so the denial tells the agent to end the turn instead. The same check stays in the `canUseTool` guard as the second layer, for modes and binaries that skip the hook. A sleep inside a loop or condition, a shell-backgrounded sleep, a `run_in_background` call and anything the plain-text parser cannot read all pass.
- MCP servers: `jarvis` (below) plus, for a logist session, exactly the catalog servers its `tools` name (`logistMcp`); regular agents and the arbiter get none by default (a squad that wants browser access defines the browser logist).

Every SDK session joins the machine-global harness session registry of the Claude Code runtime (the `cc-socks` directory), where it sits next to the user's own interactive sessions and any other session can list it. Jarvis keeps its sessions attributable and closed off there:

- The session title is `jarvis <workspaceId>/<agentId> <agentName>` (`sessionTitle`, also for logists, whose workspace part is the owner workspace of the session; a session resumed with a saved session id is retitled on start via the SDK's `renameSession`, because a persisted title would win over `options.title`).
- The harness peer tools (`SendMessage`, `ListAgents`) are in `disallowedTools` of every agent, and `crossSessionInbound: 'refuse'` opts the sessions out of inbound messages from other harness sessions.
- The short-lived one-shot probes (`askQuick`, `probeSquad`, the health-dot fallback in `agents-probe.ts`) carry their own `jarvis server/probe <name>` titles and the same refuse.
- All jarvis messaging (user turns, `tell_workspace`, logist sends, board notes) is delivered in-process through the session's `inbox()` stream, so none of it rides the harness cross-session bus and the refuse changes nothing for it: cross-session traffic of a jarvis session goes through the jarvis buses (`send_to_agent`, `tell_workspace`) only, which carry the sender's workspace and agent id.

Why so little from user settings: loading all user plugins and hooks into every agent made a trivial turn cost about 5x more tokens.

### Roles and tools

All tools live in one in-process MCP server named `jarvis`, built per agent by `jarvisTools(owner, team)`.

| Role | Depth | Tools | System prompt append |
|------|-------|-------|----------------------|
| Arbiter | 0 | board + team, over all agents, + intercom | `ARBITER_PROMPT` + project hint + notes paragraph (the rules it carries are below) |
| Lead agent | 1 | board + team, only over its own children | `LEAD_PROMPT` + `BOARD_PROMPT` (+ notes line) |
| Plain agent | 1 | board only (spawned without `lead`, the default) | `BOARD_PROMPT` (+ notes line) |
| Sub-agent | 2 | board only | `BOARD_PROMPT` (+ notes line) |

The arbiter prompt (`ARBITER_PROMPT` + project hint + notes paragraph) carries these rules:

- Write every file the user may open as a full absolute path in backticks (the chat links it through `/local-file`), and have agents save screenshots and mockups, and copy a file outside the served roots (never overwriting), into the workspace's `shared/` folder, never into `~/Documents`. The arbiter must pass the path in every task that produces such files.
- Presenting a report to the user means calling `send_report` with its absolute path and a short title: that is what lights the user's DOCS inbox and the tab dot. The arbiter calls it again when a sent report changed and the user should reread it.
- The `shared/` folder is `<notes>/workspaces/<id>/shared/` when the workspace has a notes folder (it survives archiving and deletion of the workspace; notes are committed to git, so large images add to that repo), else `<data dir>/workspaces/<id>/shared/`.
- `sharedPrompt` appends the resolved path of the first folder that `isServed()` accepts (notes `shared/`, then the data dir one, which is private to the user and exempt too) and says "(served)"; only if neither is served it names `<served root>/jarvis-<id>/` (never `~/Documents` or `/tmp`, and only when that opens too), else it says no served folder exists.
- The chat links the files through `/local-file`, which exempts only the secret-name check (never the dot check) for the id segment of `<data dir>/workspaces/<id>/shared/` and `<notes>/workspaces/<id>/shared/` (`shareBase()`, registered by `createWorkspace` and `setWorkspaceNotes`, also for `<notes>/workspaces/_archive/<id>/shared/` (registered for archived workspaces at start) and `<data dir>/archive/<id>/shared/`, and dropped again when the last workspace stops using a notes folder; archiving moves the folder, so a link to the earlier path stops working and the files open under the archive path; the id comes from the workspace name). `isServed()` applies the same segment rule, so the prompt never calls an unreachable folder served.
- Get an independent second opinion before handing a decision to the user or making a hard one itself: `send_to_agent` to the `counsel` logist of the squad when it has one (the brief states the problem, the options, the constraints and the relevant facts with absolute paths, and no preference or conclusion of the arbiter's own; the arbiter decides itself and tells the user the decision and the advice in one or two lines), else a one-shot read-only advisor agent spawned under the squad's `advisor` role and stopped after its report.
- Verification rules: no done/not-done claim about push, merge, cleanup, restart or deletion without a delegated check or "not verified"; a user claim that something is done is not evidence and is never listed again as an open item; "anything left?" is answered only with new items, user decisions or goal blockers (else "Nothing left."); routine facts of an agent's own work are not listed as unverified; "nothing is left on your side" only when verified; read a TRUNCATED report with `read_agent` before routing on it; no stop on its own reasoning or on a report whose body contradicts its VERDICT.
- Git housekeeping (merges, squashes, branch and worktree cleanup, repo state checks) goes to the `git-ops` logist of the workspace, messaged by id with `send_to_agent` (never spawned by the arbiter; through a dedicated spawned agent when the squad has no git-ops logist); the arbiter never runs git itself.

Team tools (arbiter and leads):

- `spawn_agent {name, task, role, repo?, lead?}`: `role` names a role of the workspace's squad; the role list of `id (label): description` lines, the vision marker and each role's effort lives only in the tool description, built by `roleLines()` (a role disabled for the workspace is omitted); an unknown role is refused with that list, a disabled one with a plain refusal (`resolveSpawn`, `memberEnabled`); the role carries the model and effort, there are no separate parameters. A spawn is refused while another agent that is `working()` runs in the tree the repo names or the item workdir holds (see the soft alerts above for why).
- `send_to_agent {id, message}`: also accepts a logist id of the workspace's squad and auto-spawns the logist; a logist disabled for the workspace is refused.
- `list_agents`: per agent only `id, name, status, parentId, lead, model, effort, repo, costUsd` and the first 200 chars of `lastText`, never the task; a logist row carries `logist: true`.
- `read_agent {id, offset?, max?}`: 4000 chars per call; a cut page ends with `[cut at N of M chars: call read_agent(id, offset=N) for the rest]`.
- `stop_agent {id}`: also stops a logist of the workspace's squad when the id names one (a logist disabled for the workspace is refused: its live session runs until it stops on its own); a shared server-scope logist may be stopped from another workspace of the squad, the hard-cap grant.

Board tools (every agent):

- `board_post {to, text}`: an agent's repeat of its own last note, same text and recipients, before any recipient has read it is not posted (no `board` event, the tool says `not sent: same text to the same recipients as #n`); the user's own posts are never deduplicated.
- `board_read`.
- `send_report {path, title?}`: puts a report file into the user's DOCS inbox (the reading queue behind the tab's reports dot and the docs dialog's unread group). The path must be an existing report kind (`.md`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.pdf`) inside a shared folder of the workspace, else the call is refused with a one-line reason and the queue stays unchanged. The send is the only thing that queues a file: one written into the shared folder lights nothing until an agent sends it, the user opening a queued file (its serving through `/api/local-file`, or the system open) takes it out, and a resend is the re-light for a changed file. Each send is a `report_send` event, each dequeue a `report_seen` event, so the queue survives a restart; a resend replaces its entry in place (send order kept) with the fresh mtime and title.
- `host_load` (also in the base `allowedTools` list): the cached verdict and numeric values of the `host-metrics` metric collector, one read of the hub's last good poll (`src/metric-collectors/host-load.ts`), runs and polls nothing.
  - `status` is ok, missing, unapproved, disabled or stale (`missing` also when no workspace allows the collector, so the hub never polls it, or its first poll has not finished: the metric is silent, not broken); `verdict` (ok, hold, bad) and `values` are null unless status is ok, so with no good sample there is no signal and agents work unpaced.
  - The pacing rule `HOST_LOAD_RULES` rides in `BOARD_PROMPT` and `ARBITER_PROMPT`; its `spawn_agent` part is split out as `HOST_LOAD_SPAWN_RULES` and rides only in `ARBITER_PROMPT` and `LEAD_PROMPT`, so a plain agent's prompt never mentions `spawn_agent`.
- `cmd_estimate {command}` (the command exactly as you would run it): how long the same command took on this host before: `{count, medianS, p90S, lastS}` from the machine-wide `command-durations.jsonl` (the durations of completed Bash tool calls of all agents, matched by the normalized key, never the raw command line), `count 0` = unknown; it runs nothing, reads only the store, and the `HOST_LOAD_RULES` pacing rule tells agents to ask it before heavy commands and to start small on an unknown one.
- `BACKGROUND_RUN_RULES` rides in `ARBITER_PROMPT` and `BOARD_PROMPT` (like the pacing rule) and teaches every agent the SDK's background runs: a command that will take longer than about two minutes (test suite, build, bulk script) goes to Bash with `run_in_background: true`; the agent does not block on it (it goes on with other work and checks `host_load` meanwhile), polls the output with `BashOutput` and handles the `task_notification` wake when the task ends; and it finishes or TaskStop's its own background commands before ending the goal or parking, because the idle-TTL stop of a parked session kills its background commands. The rule also says never to wait by sleeping: the harness re-invokes the session when a background command or sub-agent finishes, so the agent ends the turn instead of sleeping or polling (the live `PreToolUse` hook backs it by denying a blind foreground sleep over 30 seconds).

Arbiter only (in `jarvisTools()` under `owner === ARBITER`, and in no tool list of agents or sub-agents):

- `list_workspaces`, `tell_workspace {to, text}` and `create_workspace {name, task, project?}` (see Intercom).
- `board_remove {ids}` (note numbers from `board_read`, or `["all"]` for the whole board): a removed note is gone for every recipient, so the arbiter can clear notes of finished work; unknown numbers are reported and the rest are still removed; the removal is a `board_removed` event and survives a restart.
- The memory tools (see Agent memory): `memory_promote {file, to, name?, summary?}` copies a `.md` file up into the global, project or workspace tier (32 KB per file, secret-shape scan, idempotent `MEMORY.md` index; the only write path into the global folder, where it only stages the file for the user's approval) and `memory_task_remove {task}` removes a task memory folder, lists the deleted files and warns while live agents (running or waiting) still hold the slug, because a live agent recreates the folder on its next auto-memory write; the arbiter stops the task's agents first.
- With runners enabled: `list_runner_sources`, `watch_runners {source, ids, labels?}` (returns `[{id, runnerId, state}]`; an id a pipeline item waits on is not watched again, the pipeline already polls it), `clear_runners {ids?, keepCurrent?}`, `runners_status` (the rows of the jobs panel and of the pipeline watches and checks), `cancel_runner {source, runnerId}` and, with a notes folder too, `propose_runner_source {name, dir, report, note?}` (see Panels, jobs and open items).
- There is no tool for open items: the arbiter edits `open-items.md` with its file tools. No tool approves a runner source or a global memory promote.

`lead` (default false, stored as `Agent.lead`) decides who gets team tools and the `LEAD_PROMPT` sentence about sub-agents: the arbiter always, other agents only with `lead: true` (and below `MAX_DEPTH`).

- Any spawner, lead or arbiter, picks any role of its squad that is not disabled for the workspace: neither its own role nor its own effort restricts the choice (`resolveSpawn` in `agents-roles.ts`), and a sub-agent runs at the role's own effort or at the effort the spawner passes, never clamped. An adjustment, when the machinery still makes one, is reported as a leading `NOTE:` text block of the spawn result.
- A plain agent has no `spawn_agent` and no sub-agent text, which stops small tasks from growing unrequested sub-agents.
- Parent reports are deferred: when a turn of a non-arbiter agent ends while any of its sub-agents is `running` or `waiting`, `pump()` keeps its status `running` (it is in the `held` set), sends no `[agent <id> finished ...]` to its parent and waits.
- Child reports to a held parent are queued in `pending` and delivered together, in one wake (`deliver()` -> `push()` clears `held`), when the last sibling is done; the report goes out after the turn that follows.
- A child that ends without a report (stopped, deleted, failed session, interrupted, compacted) calls `releaseParent()`, which delivers the queued results or, with none, sets the held parent idle and reports it (its `lastText`, capped).
- Stopping the held parent clears its entry without interrupting (it has no turn) and drops its queued results. The arbiter is never held, so intercom mail, `/compact` and the running count see its real status.
- A message to a held parent starts its turn at once and carries the queued results (`push()` drains `pending`); queued results also survive a crash of its session until its next message.
- Known limits: stopping a held parent drops its queued results; a child that is deleted while its parent is held releases it only through `stopAgent()`. `held` and `pending` are in memory only: after a restart statuses reset to idle and a deferred report is lost.

Roles with team tools (arbiter and leads) get `disallowedTools: ['Agent', 'Task', ...HARNESS_PEER_TOOLS]`: the built-in Claude Code subagent would bypass `spawn_agent` and stay invisible in the graph. Every agent also gets the harness peer tools (`SendMessage`, `ListAgents`) disallowed, so no session talks to other harness sessions directly (see Sessions). Sub-agents keep `Agent`/`Task`, as their only way to fan out.

When an agent finishes a turn, its result goes to its parent as `[agent <id> finished, status <s>]\n<text>`, capped at `REPORT_CAP` (1000) characters, so reports do not fill the parent's context. The parent can call `read_agent` for the text, page by page (see `readSlice`).

Coding-agent sessions get their limits from the squad (`limits.maxTurns` exactly as set; `maxBudgetUsd` as a graceful stop at the squad limit plus the SDK backstop set 50% above it, which an unpriced connection model entry runs without, as in HARNESS.md); the arbiter has none. A turn that hits `maxTurns` ends with an error and the finished message names the limit. Details: [HARNESS.md](HARNESS.md#session-limits).

At each successful result `parseVerdict()` (`src/agents/verdict.ts`) logs the agent's verdict in the `result` event, and an optional per-repo gate (`runGate()`; `gating` in `createWorkspace` keeps the agent `running` meanwhile) can downgrade a verified report. Details: [HARNESS.md](HARNESS.md#verdict).

The git work at the end of a turn is async (changes check for the gate, `checkConflicts`, the arbiter's `commitNotesAsync`, queued per notes folder). The session bookkeeping of the result (`unsettled`, reset timers) runs first, synchronously. A reporting agent stays `running` until the git work is done, so its parent keeps waiting and reports stay bundled; it then goes idle and reports, unless a stop or delete came meanwhile (that state wins and no finished report is sent) or a new message started a turn. `checkConflicts` re-checks that Jarvis is alive and not stopped right before it delivers.

Prompts make every agent start its final message with one line `VERDICT: verified|partial|failed` plus at most 5 lines of detail; leads roll up their sub-agents' verdicts, and the arbiter routes on the verdict (on partial it sends the missing items to the same agent, at most 2 follow-ups per partial result, then treats it as failed and hands the decision to the user). The arbiter sizes the process to the task: a small task goes straight to one agent, a large or unclear goal gets a planner agent first.

Cost accounting (`agents-cost.ts`, wired in `pump`):

- A priced turn costs the sum over its assistant messages of input x `inputUsdPerMtok` / 1e6 + output x `outputUsdPerMtok` / 1e6 + cache reads x `cacheReadUsdPerMtok` / 1e6 (default 10 percent of the input price; sub-agent calls included, the SDK's `total_cost_usd` ignored).
- An unpriced connection model costs $0, with one exception: a turn through the built-in Anthropic login keeps the SDK's `total_cost_usd` (the one source where that field is real; a resumed session continues its saved total), unless the login's model entry carries `pricing` (a priced login entry counts like a gateway's).
- `costUsd` never falls.
- `stopAgent` on a working agent calls `q.interrupt()` instead of aborting, so the turn ends with a result carrying its cost; `pump` then keeps the status `stopped`, skips the parent report and aborts the session (a 5 s timer aborts anyway if no result comes; a turn blocked on a permission prompt usually loses its spend).
- Spend of deleted agents is `removedUsd`, rebuilt by `restore()` from the log: `removed` adds the agent's replayed `costUsd`, `removed_cost {usd}` is the result of a turn that ended after its agent was deleted.
- `summary().costUsd` (tab title) is `removedUsd` plus all agents; the panel's Σ stays per agent subtree. The fake SDK's `interrupt()` ends the running turn with an `error_during_execution` result that carries the cost.

Squad cost ceiling (`agents-ceiling.ts`):

- The ceiling is `squad.costCeilingUsd` (default 50, `0` = off) and enforcement is per workspace: each workspace's own `summary().costUsd` against its squad's ceiling, because one shared pool would let one busy workspace starve seven idle ones.
- At each `result`, the first time the total passes 80% of it, the arbiter gets one warning (`ceilingWarning`, a `routed` event from the agent whose result crossed it, once per workspace per process).
- At 100% `spawnAgent()` (the one path of `spawn_agent` and the pipeline spawns) throws `ceilingRefusal`, a plain message naming the squad, the total and the ceiling; logist spawns intentionally skip the check (they are squad infrastructure, not user-requested agents).
- The ceiling is economic: it refuses new spawns, it never stops or limits running agents, which keep spending (including pipeline pool agents handed the next item, `send_to_agent` turns and held-parent wakeups); a turn in progress is not in the total until its result.
- In `pipeline_advance` (and the intake route `advanceSource`) a spawn that throws, the ceiling or any other error, commits `pipeline_stopped {reason: paused, note}` through `pauseOnSpawn()` and returns an `ESCALATE:` line (also to the chat) instead of throwing: the `pipeline_moved` event is not logged, so the item stays in flight at its step with its agent; the pause note carries the exact `pipeline_advance({...})` call and after `pipeline_start {resume}` the arbiter repeats it.
- `begin()`'s `capHit` (spawn or live cap) pauses the same way. The pipeline spawn closure calls the ceiling check before `itemWorkdir()`, so a refused spawn leaves no worktree or branch. `create_workspace` is not blocked (a new workspace has its own total).
- Details: [CONNECTIONS.md](CONNECTIONS.md#cost).

Soft cost alerts go to the parent by the same route, once per session each, and never stop anything:

- `[agent <id> context <n>k tokens, over <m>k]` when one call's context (input + cache creation + cache reads of a non-subagent assistant message) passes the agent's own soft bound (`alertThreshold` in `src/agents/reset.ts`: `contextWindow x reset.softPercent` of its model entry, the same lookup and session-max cap as the arbiter's reset, the fixed 200k `ALERT_FALLBACK_TOKENS` without an entry; re-armed by a compaction).
- `[agent <id> cost $<n>, over $10]` when `costUsd` passes `BUDGET_ALERT_USD` at a result.
- Both notices say the agent is still running and forbid spawning a replacement into its worktree: the parent must send a stop instruction, wait for the stop report, and only then restart the agent with a summary. `spawn_agent` refuses a spawn whose named repo or item workdir is the cwd of an agent that is `working()` (running or waiting), with the owner named in the error; the spawning parent, and any owner that is not working (stopped, idle at a stopping point, dead session), never blocks the spawn.
- Reports longer than `REPORT_CAP` (1000) are cut by `capReport()` and end with a `[TRUNCATED at 1000 of N chars, ...: call read_agent("<id>") ...]` marker; `BOARD_PROMPT` tells agents to list open or unverified items first in their report body and not to re-run a check whose result is already in the brief or the same turn.
- Prompts also steer leads to coordinate only (no code reading) on sonnet, and large reviews to one reviewer per diff area.

### Notes folder

The notes folder (layout, prompts, commits and their attribution, archive and restore, `WorkspaceMeta.notes`) is documented in [NOTES.md](NOTES.md). The code is `src/notes/notes-layout.ts` and, in `src/agents/agents.ts`, `prepareNotes()`, `notesGit()`, `commitNotes()` and the attribution map `notesOwner`.

### Board

A per-workspace list of notes `{n, from, to[], text, at}`. `to` holds agent ids, names, or `"all"`. `boardSeen` tracks the last note number delivered to each agent. Notes are delivered by prepending them to the agent's next incoming message, so they never interrupt a running turn. Notes addressed to "all" are delivered only for 2h after posting (`at`); notes addressed to a specific agent never expire. The user can post too (`/api/board`). The arbiter can remove notes with `board_remove {ids}` (the note numbers, or `["all"]` for the whole board): a removed note is gone for every recipient, the removal is a `board_removed` event in the log so it survives a restart, unknown numbers are reported and the rest are still removed, and a removed number is never reused (`postNote()` numbers a new note above every seen mark and every removed number). The agent-log fetch and the snapshot filter `board` lines the same way `unread()` filters delivery: a removed note, and an "all" note past its 2h window, leave no line in any agent's log (the `board_removed` event itself stays in the log for audit and is never rendered); a note addressed to a specific agent stays visible at any age.

### Intercom

Arbiter-to-arbiter messages across workspaces, arbiter only (the other agents never get these tools).

- `tell_workspace {to, text}` runs `tellWorkspace()` in the sender.
- `to` holds workspace ids or names (case-insensitive), `"same-project"` (other workspaces with the same `project`) or `"all"`.
- The sender is never a target, an unknown id or name is a tool error naming it, and nothing is sent when any entry is unknown.
- Each target's `receive()` appends `{n, fromId, fromName, text}` to its `mail` queue and emits `intercom`.
- `deliver()` prepends unseen mail to the arbiter's next message as `[messages from other workspaces]` (after the board notes block, which comes first in the text), advances `mailSeen` and emits `intercom_seen`.
- The queue is rebuilt from those two events by `restore()`, like the board.
- A message over `MAIL_CAP` (12000) characters is rejected with a tool error before anything is queued, never truncated.
- Every line break (`\n`, `\r`, `\v`, `\f`, U+0085, U+2028, U+2029) is followed by an indent in the delivered block so a message cannot fake a header or user text; the prompt says these messages are not from the user.
- Names `all` and `same-project` are keywords, so a workspace with such a name cannot be addressed by name; several workspaces with one name all receive the message.
- Every message wakes: an arbiter whose status is `idle` gets a turn at once (`wake()` calls `sendToAgent`, recorded as `routed` from the sending workspace's id, so the mail rides along).
- One that is working has the mail delivered at the end of its current turn (the deferred delivery in `pump()`: at the arbiter's idle transition, after the turn-end git work, it pushes a `Message from another workspace, see above.` wake of its own; a reset in progress delivers it with the reset's seed turn instead, an interrupted or failed turn keeps it queued). While it waits, the tab shows the unread count (`summary().intercom`, rendered as a badge), which clears at delivery without any user write.
- A stopped or failed one only queues, so a user Stop wins, and the tool result lists the targets that were not woken.
- `restore()` turns an `error` arbiter into `idle`, so after a restart it can be woken; a `stopped` one stays stopped.
- `same-project` from a workspace without a project is a tool error.
- All targets are queued first, then woken; a failing wake is reported in the tool result and does not fail the call.
- Loop guards (wakes of an idle target only; the idle/busy/stopped test comes first, so such a target gets the `not idle` text, never `limit reached`, and a send that is queued only never counts).
- Window: each workspace keeps the times it woke each target (`wakeLog`, clock `wakeClock`, `performance.now()` by default) and wakes the same target at most `URGENT_WAKE_MAX` (4) times per `URGENT_WAKE_WINDOW_MS` (5 min).
- It bounds how fast a loop runs, not how long, since a slow ping-pong never fills it.
- Chain cap: a module-level counter per unordered pair of workspaces (`pairChains`) counts wakes in both directions.
- After `URGENT_PAIR_CHAIN_MAX` (6) wakes further sends between the pair are queued only, and `sendToAgent` from the user to either arbiter drops that workspace's counters (in memory only, a restart clears them).
- A queued message is read at the recipient's next turn.
- Either limit makes the target `limited` in the result.
- `create_workspace` is refused by `fromOutside` alone (a wake is a send from another workspace).
- The tool result names what happened: `recipient woken: <ids>`, `queued only, not woken: wake limit reached ...` (window or chain cap), or `queued only, not woken (not idle ...)`.
- The UI logs received mail in the target Jarvis log as `✉ from <name>: text` and shows the sender's workspace name for the wake line.
- Limit, as for the board: `deliver()` marks mail seen before the SDK has read the message, so a crash in between loses it.
- `list_workspaces` returns the other workspaces with id, name, project, running and waiting counts.

`create_workspace {name, task, project?, ceiling?}` runs `createWorkspaceFor()`: `addWorkspace()` makes a new workspace with the sender's model and effort and the same notes folder (for a `project` other than the sender's: `projectNotes()` of it, else the sender's; the new workspace gets its own `workspaces/<id>/` there, and its first message names the creator's folder as read only; `project` must be absolute, default the sender's), then sends its arbiter `[task from workspace "<name>" (<id>)]` plus the task, from `workspace:<sender id>`. The sender keeps running. Refused with a tool error when the arbiter's current message came from another workspace (`fromOutside`, which a wake also sets), so only the user can grow a chain of workspaces; after `MAX_CREATES` (3) creations since the user last wrote (`sendToAgent` with `from` `'user'` resets the count and the flag); for an empty name or task, a task over `MAIL_CAP`, a relative `project`, or a name that an existing workspace already has (case-insensitive).

### Agent memory

Every agent session keeps a memory folder of durable facts (`src/agents/agents-memory.ts`): the SDK settings carry `autoMemoryEnabled: true` and `autoMemoryDirectory` of the resolved tier. The short-lived probes pass `autoMemoryEnabled: false`, and `JARVIS_MEMORY=0` (default on) unsets the settings, removes the two tools and the prompt lines, so every session runs without memory. Four tiers, first match wins:

- **Task.** `spawn_agent` with `memoryTask` (slug `[a-z0-9-]{1,40}`) gives every agent of that task one folder; the same slug shares one folder, and sub-agents inherit their parent's task folder. Task folders live in the workspace data folder (`memory-tasks/`), so archive and restore move them with the workspace (see Workdirs, git worktrees, deleting and archiving).
- **Project.** An agent whose workdir is a git repo gets `<data>/memory/projects/<slug>-<hash8>`, the hash of the repo path, so every agent of that repo shares one folder across workspaces.
- **Workspace.** Everything else gets `<data>/workspaces/<ws>/memory`.
- **Global.** `~/.claude/jarvis-memory/global/` holds durable cross-project rules in its `MEMORY.md` plus promoted files. Only the arbiter gets that index injected into its system prompt, capped at 4 KB; agents receive nothing global, the arbiter distributes the rules a task needs in its brief.

Arbiter-only tools (`MEMORY_TOOLS`): `memory_promote` copies a `.md` file up into the global, project or workspace tier (32 KB per file, secret-shape scan, idempotent `MEMORY.md` index) and is the only write path into the global folder, where it only stages the file for the user's approval; `memory_task_remove` removes a task memory folder and lists the deleted files. The arbiter prompt tells it to invoke the `jarvis-skills:memory` skill before either call.

A promote into the global tier never lands on its own: `memory_promote` with `to: global` copies the file into `$DATA/memory-promote-staging/<name>-<hash16>/` (the copied file plus a `meta.json` of `name`, `summary?`, `from`, `stagedAt`, `sha256`) and emits `memory_promote_proposed`. A pane in the Questions dialog shows the pending promotes of all workspaces while the staged copy exists. Only the user's `POST /api/memory-promotes/approve` executes the promote, moving the staged copy through the full validation again (an oversized, badly named or secret-shaped copy is dropped, and the holding workspaces are told; a transient failure of the write itself, the index lock or IO, keeps the staged copy, so a retry works); `POST /api/memory-promotes/reject` drops the staged copy, the promoter's source file stays wherever that arbiter wrote it. Archiving a workspace, or permanently deleting an archived one, drops its staged promotes: no list shows them any more. No tool approves one: the POST Origin check is the human-only gate, as for runner sources. The arbiter prompt carries a pending-promotes section beside the global index, so the staging workspace knows what still awaits the user. `globalMemoryDir()` honors `JARVIS_GLOBAL_MEMORY_DIR` (tests and e2e point the global tier at a throwaway dir with it).

Two writers meet at a tier's `MEMORY.md`: this workspace's promote and, in another workspace, another arbiter's promote into the same tier. Every jarvis-side index update runs under a lockfile next to the index (O_EXCL create, short retries, takeover of a stale lock left by a crashed writer) and lands through temp-file plus atomic rename. The SDK's own auto-memory writer takes no lock: against it last-writer-wins remains, the lock serializes jarvis-side writers only.

Deny story: writes are denied into every memory dir except the agent's own resolved one (its own task, project or workspace folder per the resolution above); that covers the global folder, every other workspace's, project's and task's folder, and the agent's own workspace folder when it resolves to the task or project tier. Write, Edit and NotebookEdit into them are denied by settings deny rules plus a live `canUseTool` guard. Known residual risk: any Bash-made detour, e.g. echo into a file or a symlink, bypasses the file-tool deny; it is accepted and documented, not caught.

### Arbiter context reset

`src/agents/reset.ts` holds the pure logic (`resetLimit()`, `atResult()`, `resetSeed()`, unit-tested in `test/agents/reset.test.ts`); `src/agents/agents.ts` wires it in. The window comes from the spawned model's `contextWindow` entry of the connection when it declares one, else the session-reported window (`a.context.max`); when neither is known, the flat internal defaults 150000/200000 remain as constants. The bounds are the `reset` percents of that model entry (`resetEntry()`): `softPercent` (default 50) and `hardPercent` (default 75) of the window, soft lower than hard (the percents are validated on the connection model entry, squads and roles carry no reset fields). The soft bound waits for a calm moment, the hard bound resets at the next result. Sub-agents are not reset; they keep the context alert.

Per session, `ctx` is the size of the last top-level assistant call. After each successful arbiter `result` (not interrupted, not stopped) whose `queued_turn_count` is 0 the session arms a one-second timer (`s.settle`); a result that leaves turns queued does not, the last one does. Any push, or a message that belongs to a turn (assistant, user, stream event, `init`, `compact_boundary`, and `system/status` such as `requesting` or `compacting`, the first message of a turn that the SDK delivers by default, also for a turn nobody sent), clears the timer; notifications that trail a result (background-task or hook updates, and `session_state_changed` when `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` is set: `running` clears the timer, `idle` does not) do not. So `settleCheck()` runs after a quiet second, and never cuts off a queued turn. Messages pushed to the session get a sequence number and stay in `s.unsettled` until a result with `queued_turn_count` 0 that follows them (the SDK may fold, merge or delay sends, so no count of ours is trusted); a push after the last message of that turn (`s.seenSeq`) stays. `settleCheck()` calls `atResult()` inside a try/catch (it runs in a timer, errors are logged): above `hard` it acts at once, above `soft` only when calm (no other agent running or waiting). A `compact_boundary` sets `ctx` to the compacted size and clears `handled`; a context measurement that returns after a reset is ignored. `floor` is the size of a reset session's first turn (`born`, set from `resetBorn`); both bounds are raised to at least `floor + 50000` (`RESET_MARGIN_TOKENS`), so a session that starts large does not reset again at once (a warning is logged once and the reset skipped).

Save-then-reset: the first time over a bound `atResult()` moves the phase to `saving`. With a notes folder, `settleCheck()` emits a `routed` event from `system` and pushes a save-notes request (`[context Nk tokens, over the reset limit] ... Update <notes>/workspaces/<id>/status.md, .../open-items.md and your journal ...` plus the open-items format sentence) without `deliver()`, so unread mail and board notes wait for the seed; without notes it resets at once. The result of that turn, after another quiet second, resets. In `saving`, the messages that the old session handled meanwhile are kept in `s.handled` with its reply, and unhandled ones in `s.unsettled`; both go into the seed. `resetArbiter()` (synchronous) kills the session, emits `session` with no id and `compacted` with trigger `reset`, zeroes `a.context`, then sends `resetSeed()` as a `system` message: workspace name, project, notes folder, agents (own character budget, `AGENTS_CAP` 4500), last text and the handled and unhandled messages, capped at `SEED_CAP`. It skips with a warning when the workdir is missing; if the seed send fails the old session id is restored. `restore()` sees the reset `compacted` event without a following session id (`resetUnseeded`) and resends the seed, rebuilt from the current agents (those that were running when the server went down are marked as interrupted by the restart, no report will come) plus the `unhandled` and `handled` lists that the `compacted` reset event carries (so statuses are not stale), as a fresh session (`resetBorn`, so the floor guard applies). `restore()` also rebuilds `fromOutside` and `created` from the logged `routed` events to the arbiter (a `/compact` entry is skipped, as `sendToAgent` does not see it) and `create_workspace` tool events, so a restart does not lift the `create_workspace` limits.

The seed built by `resetSeed()` marks the old session's last message as possibly stale: the new session must not repeat its open items or "on you" lists without re-verifying them. In a workspace with a notes folder it also names `open-items.md` and tells the session to keep `[ ]` items as not verified, not sweep them or spawn check agents for all of them (a delegated check for one item it acts on is fine), and close one only on evidence already in an agent report or from a delegated check.

A reset never moves or stops agents, the board or the event log; only the arbiter's SDK session changes.

### Model and effort

The model and effort of a session come from its role in the squad of the workspace (`agents-roles.ts`): a role names a connection and one of its model ids, and an effort of low, medium or high (default medium). The arbiter takes `squad.arbiter` (`{connection?, model, effort?}`); a squad without an arbiter block runs it on the built-in Anthropic login with the default model (`ARBITER_MODEL`, sonnet) at medium effort. An agent spawned without a role keeps the workspace's own connection choice, else the squad arbiter's connection and model; a spawn, a logist spawn and any send that would start a session (the arbiter's own path included) refuse up front when the resolved connection, or the login catalog under no connection, does not serve the model it would run (`offCatalog` in `agents.ts`; a wrong-catalog arbiter, role or logist of the squads file is already refused at boot by the config validation). The connection's `effortMap` may translate the effort word for its gateway (`effortFor`, applied at session start and at live `/config` changes). `configure(id, {model, effort})` changes a live session at any time through `q.setModel()` and `q.applyFlagSettings({effortLevel})`; the model list of the sidebar picker is the models of the agent's connection (the login catalog under no connection) as the client resolves it in one shared helper (`connOfAgent` in `public/js/squads.js`, the same chain as the server: the agent's own connectionId, else the workspace's choice, else the squad arbiter's), the effort list is low, medium, high.

### The per-workspace chain

Each workspace serializes its own mutating work through one promise chain: `chained()` in `createWorkspace()` (agents.ts) runs every task in call order, and a rejection never breaks the chain (the next task runs whatever happened). The chain is injected into `createPipelines` as the `chain` dep. Chained are the twelve mutating methods of the pipeline api - `start`, `advance`, `autoAdvance`, `restartNotes`, `sweep`, `externalLine`, `pause`, `resume`, `setPool`, `setPoolAuto`, `next`, `stop` - and the three agent facades `spawnAgent`, `stopAgent` and `sendToAgent`, so two spawns, sends or moves of one workspace can never interleave across an awaited git call. The raw cores (`spawnAgentCore`, `stopAgentCore`, `sendToAgentCore` in agents.ts; the raw locals of pipeline-wiring such as `advanceRaw`, `settle` and `dispatch`) run only inside a chained task. Deadlock rule: code that already runs inside a chain task calls the raw cores only, never the chained api or a chained facade - awaiting one there would wait for the current task itself. Detached callers - a script handle's done callback, the drift and autoscale ticks, the jobs `onChanges` handler, timers and event handlers - always go through the chained api or facade.

## Panels, jobs and open items

Panels are named blocks of live data that the UI pins above the arbiter chat. One seam, two sources.

**Seam (`src/panels/panels.ts`).**

- Per workspace, `createWorkspace()` builds `panels = createPanels(emit, panelsLast)` and returns it.
- API: `setPanel(p)`, `removePanel(id)`, `setPanelStatus(s)`, `onPanelAction(id, handler)`, `panels()`, `runAction(id, action, args)`, `restore(ev)`, `snapshotLines()`.
- A `Panel` is `{panelId, kind, title, data, badge?: {text, level: active|ok|warn|error}}`; a `PanelStatus` is `{panelId, at, ok, error?, detail?}`.
- `setPanel` with data identical to the last version writes nothing, a changed one writes one `panel` event; `restore()` keeps the last `panel` per id and honors `panel_removed`.
- `panel_status` is in `TRANSIENT` (freshness is not state worth replaying) but `snapshot()` adds the latest one per panel, so a new client sees it.
- An action reaches the handler registered for a panel that exists; an unknown panel or action is 400 (a handler may throw an error with status 409), through the existing `statusOf()`.
- `summary().panels` is `[{panelId, badge}]` for the tab badges.
- The seam has no knowledge of kinds.

**Daemon supervisor (`src/runners/runners.ts`, manifest `mode: daemon`).**

- A daemon runner serves one item.
- Each tick of its type reads the status file (a file read, never queued; the object is validated like a oneshot output and becomes the row), re-attaches or starts the process when none runs, and enqueues a `signal` entry; on dispatch the server sends `SIGUSR1` and the daemon rewrites its status.
- A start goes through a `start` entry of the type queue.
- A daemon must install its SIGUSR1 handler before its first status write: Jarvis sends no signal before a status file exists (the default action of SIGUSR1 ends a process).
- A fresh write is expected within `max(timeoutS, 3 x pollS)` after a signal, else the row is marked stale.
- An exit is noticed at the next tick and restarts the daemon after a backoff of 1x, 2x, 4x `pollS` (capped by `limits.backoffMaxS`; a daemon that ran 4 x `pollS` starts again at 1x).
- The hash pin is checked before every spawn and re-attach (for a oneshot run when its queue turn comes, right before the spawn); a changed, disabled or unapproved type kills every daemon of that type in the workspace, also one of the last server life that has no supervisor entry yet.
- A terminal row, `clear_runners`, `unwatch` and `dispose()` (workspace archived) kill that daemon whatever its policy and drop its waiting queue entries.
- `stop()` (server shutdown, hooked to SIGTERM and SIGINT in `server.ts` through `stopRunners()`) kills `kill_on_stop` daemons and leaves `survive` ones running with their `pid` file.
- `start()` (workspace load) re-attaches a `survive` daemon when the pid is alive and is the recorded process (same start time), otherwise removes the `pid` file and starts a new one; a live process with another start time is never adopted.
- At most `limits.maxDaemons` run at once; the rest waits for the next tick.
- Tests: `test/runners/runners.test.ts` (`daemon` cases), `e2e/runners/runners-daemon.spec.ts`, fake daemon in `e2e/fake-runner-source/fake.ts`.

**Jobs (`src/runners/runners.ts`).**

- Panel `jobs`, kind `jobs`, title `Jobs`, `data = {rows}`.
- The panel holds the user's rows only: a pipeline's watch refs and check ids are polled by the pipeline's own instance of the same factory (`pipeJobs` in `agents.ts`) and never appear in the jobs payload, so the jobs poll cycle and its refresh can never trigger or advance a pipeline item. An id the arbiter itself watches is that one row; a pipeline item waiting on it reads it (no second row, no double poll).
- A row is `{id, runner source, label?, state, detail?, step?, progress?, startedAt?, finishedAt?, link?, costUsd?, error?, stale?, pending?, changedAt?, asOf?, watchLabel?, srcLabel?, fields?, parent?, agent?, pollSOverride?}` (`parent` and `check` sit only on the pipeline instance's rows).
- `pollSOverride` is the tick of this runner set in the Runners dialog.
- `watchLabel` is the label given to `watch_runners`; it wins over the runner source's, which stays in `srcLabel`.
- States: `queued`, `running`, `waiting`, `done`, `failed`, `stopped`, `unknown`; `done`, `failed` and `stopped` are terminal.
- Badge: `✕N` failed (error), `⚠` stale (warn), `◐N` waiting (warn), `▶N` running or queued (active), none when all rows are finished (a tab never signals "all fine").
- Client: one flat list of the rows of every runner source of the workspace, sorted failed, running, waiting, queued, ended (newest change first inside each group; a manual drag order wins, `Reset order` clears it).
- Each row read only (no cancel button, no tick field) with a reserved 28 px cross slot that ended rows fill with the remove button: a framed 24 px icon slot (the glyph at the `--icon-md` tier, the frame on all four sides, the house radius), right-anchored to its column with the same 3 px of air as the # chip; the red danger reads on the button's own hover only, a plain row hover changes nothing.
- The full start stamp of a row rides a painted tooltip (`.jr-tip`, the house tip pattern: fixed on the body so it escapes the body's scroll clip, mono, below the row's right end, clear of the pointer, a long stamp cuts with an ellipsis), not the native title.
- A `button.jf` in the section header (`Runner: All runners, 11 jobs`, or `Runner: <name>, <mode>, N jobs`) opens a `role=listbox` popover (`.jf-pop`, one per page, re-bound to the fresh button on every redraw). The button exists only while two or more runners have rows: with no rows, or rows of one runner only, there is nothing to choose and it is absent.
- The popover holds `All runners` plus one `role=option` per runner that still has rows (alphabetical; an approved runner without rows is never listed): name, `stale` (warn) and `N failed` (crit) chips, neutral `not checked`/`changed`/`outdated` chips, and the muted `mode, N jobs` tail. The popover is capped to the viewport height and scrolls when long.
- The choice is stored per workspace as `runner` in the `jarvis.panels.<ws>` localStorage entry (absent = All runners; a stored runner that is no longer offered falls back to All runners).
- The keys `tab`, `tabOrder`, `closedTabs` and `added` are never written and are ignored when read.
- With one runner selected, a thin `div.jb` banner above the list names the stale reason (`stale since <time>: <error>`, the changed or marked note, plus a REFRESH button) or `N jobs failed`.
- With All runners there is no banner (the chips carry the state).
- There is no add button anywhere in the panel: runners are enabled in Workspace setup, Runners tab.
- The column state is one `colsId` `jobs` per workspace (widths under `jarvis.cols.<ws>.jobs@<source>` are never read).
- The free `fields` cells of the rows become extra columns client-side (the pipeline check-column pattern: `colsFor('jobs')` takes the union of every row's `fields`, first-seen order, at most eight, the raw key the label, `def: auto` between Detail and Progress); a row without a key shows the dash, and with no row carrying fields the columns are gone. Same hide/show, order and width state as every column, one `data-ck="f-<key>"` cell per row per column.
- A column no row fills is hidden by default, and the column button badge counts only hidden columns that some row fills.
- The wide layout scrolls sideways (`.pn-body` overflow-x, nothing sticky), Job `minmax(240px, 2fr)`, Runner 120, Id 110, Step 120, Detail `minmax(180px, 1fr)`, Progress 80, Time `minmax(90px, max-content)` (the longest cell keeps its whole text when the table has room), Cost 72, x 28.
- The header summary is count chips (crit failed, warn waiting, ok running, n the rest, at most three plus one `+N` more, the full text in the `title`).
- The refresh button shows only while the section is open. A forced round is an honest pending with no words: the button (both seats, the toolbar's and the stale banner's) becomes the spinning glyph alone, disabled and aria-busy until the click's POST answers. The action acks at once and the forced round runs on its own behind the reply (its end reaches the UI through the always-sent `panel_status`, changed rows or not), so however slow the runner source is, and also on a panel whose rows all render nothing (restored pipeline watches), the spinner is a short blink. A click while a round runs is a silent no-op (the guard is the workspace, so the rebuild of the head mid-round keeps the pending).
- Actions: `unwatch {id|ids, runner source?}`, `clear {keepCurrent?, ids?}` (default keeps queued, running, waiting and unknown; drops finished rows), `refresh` (poll now; the action replies at once, the round runs behind the reply).
- The watch list lives only in the panel's last `data.rows`: after a restart `load()` rebuilds it (over `MAX_ROWS` = 200 it drops finished rows, oldest first, and never an unfinished one) and polling starts only when a row is unfinished.
- Finished rows are never polled again.
- A poll round of one runner source runs it as one child process per id (argv, no shell, env base plus `env.pass`/`env.set`, killed at `timeoutS`), validates the output as untrusted, and applies each row the moment its own call resolves, so a slow or hung id holds back no other row.
- It calls `setPanel` only when a row changed (time passing is no change).
- An id watched or checked while a round runs gets its call enqueued at once through the queue: its first data does not wait for the round's end.
- Slow fields run on their own cadence with `--fields`.
- Failed polls back off 1x, 2x, 4x up to 5 minutes.
- The installed folder is hashed again before each poll; a mismatch stops the runner source and marks its rows stale.
- No LLM turn and no agent per poll.
- Changes go to the arbiter as one `[runners]` message per poll round of a runner source (`systemNote()` in `agents.ts`), so no source's flush waits on another source's round.
- An idle arbiter is woken, a busy one gets it in its inbox, a stopped or failed one is not woken and gets it, with the 10 newest notes, in front of its next message.
- `notify` in the manifest filters which changes count (except the final status of an id a pipeline watch step waits on).
- The same path carries `[runner sources]` messages (an approval or a rejection) and a `[runners]` notice when a runner source's files changed.
- A runner source whose manifest is older than Jarvis writes keeps running and shows a note in the Jobs panel (`outdated` in its `detail` entry of the panel status; a neutral chip on the runner's filter item), never an arbiter turn.
- That `detail` entry also says `busy` (a round in progress), `backlog` (queue entries of the type waiting) and `roundMs` (the last round's duration).
- A round that runs longer than the source's pollS logs one warning to server.log, because the queue tick, not pollS, paces a round: N ids take about N ticks.
- `WorkspaceMeta.runnerSources` (optional list of names, persisted) limits which approved runner sources a workspace may use; unset means all.
- A runner serves one item: its `runnerId` is the first 16 hex characters of sha256(workspace, runner source, item id) (a check row hashes workspace, source, item id, parent and check name), stored in the row and shown in `runners_status`, the `[runners]` message and the log lines.
- A runner source call gets `{id}` once and the rows it prints for other ids are dropped with a warning.
- Every fast and slow run waits its turn in the queue of its runner type (`runner-queue.ts`) and every queue event is logged (`runner-log.ts`).
- `jarvis runner-check <folder> <id>` takes exactly one id and exits 2 with the usage otherwise.

**Metrics (`src/metric-collectors/`).**

- Panel `metrics`, kind `metrics`, title `Metrics`, `data = {sources: [{name, script?, state: ok|stale|failed, at?, err?, failAt?, metrics: [{id, label, group?, value, unit?, state?, range?, text?, default?, always?, hint?, hist?: [[atMs, value]]}]}], total: number}`.
- `total` = the approved collectors that exist machine-wide, whatever any workspace enables, so the stub can tell "no collectors yet" from "none enabled here".
- Never written to the event log (`setPanel(p, null)`).
- A metric collector is its own entity, separate from runner sources.
- Own registry: the shared `createRegistry`/`loadSource` of `src/runners/runner-sources.ts` with collector paths `metric-collector-sources.json`, `metric-collector-staging/`, `metric-collector-old/`, folder `paths.sourcesDir` of `metric-collectors.json`.
- The approval pins only the program file the manifest's command points at, so a `manifest.json` edit never unapproves a collector, a program edit does.
- Own manifest: schema 1, `templates/metric-collector/schema.json`, validated by `validateAgainst('collector-manifest', ...)`.
- Own config: `$DATA/metric-collectors.json`, schema 1, `src/metric-collectors/metric-collector-config.schema.json`, read by `initCollectorConfig()` at the top of `server.ts` before it listens.
- A must-have fault prints a plain message and exits 1, any other fault warns and uses the default.
- `enabled: false` turns the whole feature off, there is no env flag.
- One hub per server (`metricCollectorsHub()` in `agents.ts`) polls each approved collector that at least one workspace allows (`activeIn(name, wsList)` in `metric-collectors.ts`, checked live), once per its `pollS` with `runProcess()` under one global cap (`limits.maxConcurrent`, no queue).
- The Runs tri-state `true` = Everywhere overrides every workspace list, `false` = Nowhere blocks them all, no override = Per workspace follows the list.
- The poll env sets `PYTHONDONTWRITEBYTECODE=1` and the folder hash of `hashFolder()` skips `__pycache__` folders and `.pyc` files, so Python bytecode caches never void an approval; a command or args entry that resolves to one is refused in `loadSource`.
- The hub hands each result to the sinks whose workspace allows it (`meta.metricCollectors`).
- Failed polls back off 1x, 2x, 4x the tick, and the folder list is re-read after `RELIST_MS` or a rescan.
- Each workspace has a sink (`createMetricCollectors`, wired in `agents.ts`).
- It derives the state (failed = last poll failed, last values kept; stale = could not run at all, or no good poll for 3 x `pollS`).
- It records the sample of a good poll once in the shared history (one `metric-collector-samples.jsonl` in the data dir, one shared `History` per log file, written once per poll, not per workspace, pruned by safe rewrite to `limits.retentionHours`).
- It rebuilds the panel from it at start (restored values and, when the log line has them, the stored label, default and always flags; lines written before the metadata was stored fall back to the id as the label).
- It runs a 5 s timer for the clock-driven states, and resyncs when the allow list changes.
- `viewOf()` applies the stored show mode (`metric-collector-settings.json`) where the output becomes panel data ("always" forces a metric on the card, "off" hides it until the user shows it) and publishes the failure time (`failAt`) of the last failed poll next to `err`.
- `hist` is `downsample()`: the newest 30 points raw, older ones averaged into 30 buckets.
- The badge is `✕N` (failed) or `⚠` (stale); parser warnings go to `panel_status.detail`.
- With the feature on and nothing shown, the panel is still published with an empty `sources` list (the no-collectors stub basis); `enabled: false` means no panel.
- At server start `seedBundledCollectors()` seeds the bundled `host-metrics` collector (`templates/metric-collector/host-metrics`: load, RAM, root disk, swap, an optional GPU, verdict and reason) into the sources folder and approves it.
- The shipped hash sits in `$DATA/metric-collector-seeds.json`, so a folder the user deleted stays deleted.
- An unreadable marker is quarantined as `.bad` and read as unknown, never as fresh; the approval record is written only when seeding or upgrading, never repaired at start.
- A folder still at the shipped hash upgrades silently (the on-disk `manifest.json` is kept) and a folder the user changed is never touched.
- `JARVIS_SEED_COLLECTORS=0` skips all of it; test servers set it.
- The dialog reads the same data through the API.
- `GET /api/metric-collectors?ws=` adds a compact `live` block per row (`{state, at?, failAt?, err?, restored?, script}`, and with metrics `rows: [{id, label, value, state}]` plus `verdict` (the worst row state), the same reading `pool_autoscale` takes, so the Pipelines dialog's metric-targets picker needs no per-collector fetch; null when not shown there).
- `GET .../metrics?name=` carries each metric's newest `value`, `unit`, `group`, `hint`, `state` and `text` flag next to its descriptors.
- `GET .../hist?ws=&name=&id=` answers one metric's downsampled `[atMs, value]` pairs (400 a bad name or id, 404 an unknown workspace or collector, `[]` when none).
- A truncated entry of `GET .../files?name=&hash=` also carries `totalLines`.
- The list answer also carries `limits` (`minPollS`, `maxPollS`, `minTimeoutS`, `maxTimeoutS`), the bounds the dialog's field checks quote in their messages.
- The dependents guard rides on the same list: each row also carries `dependents {count, names}` (the pipelines whose `pool_autoscale.metrics` name the collector, that workspace's own with `ws`, every workspace's in the global scope; absent when none does).
- The card head shows them as a cyan counter chip next to the name plus a muted line with the names under the head.
- The proposal and re-approve panes and the ask card show them as an amber warnbar above the buttons.
- The decided note appends to the arbiter's message.
- One system note to the arbiter of each workspace with dependents fires when the pin check flips an approved collector to `changed` by an out-of-band file edit (once per flip, the hub's `onNotice`, not per poll; a collector nothing depends on stays quiet).
- Arbiter tools: `list_metric_collectors` and the singular `metric_collector_status {name}` (current values from memory, no run).
- Every agent, not only the arbiter, also gets `host_load`, which reads the hub's last good poll of the collector named `host-metrics` and answers `{verdict, values, ageS, status}` with no fallback numbers of its own (see Roles and tools).
- Approval is `propose_metric_collector` (needs a notes folder, the decision is recorded in `metric-collectors.md` there, the offer rules point to the skill `jarvis-skills:metric-collector-offer`).
- The UI (`public/js/panels/metrics*.js`, settings dialog `public/js/metric-collectors.js`, a master-detail like the Runners dialog whose detail pane is a fixed head over four peer tabs, Settings, Manifests, Show Mode and Code, shared with the Metric collectors tab of Workspace setup) builds its own summary from the same data.
- The layout (panel switch, hidden sources, per-metric visibility, order of cards and tiles, group headers, graphs) lives server-side per workspace in `metrics-ui.json` in the workspace data folder.
- The head's gear button (`.ms-gear`, the cyan icon look of the dialog gear on the shared `.pn-btn` frame) opens the panel settings popover `.ms-cfg` (about 340px, the viewMenu surface, one popover on the body built like the columns popover: it follows the head across redraws, closes on outside press, Escape, folding, a workspace switch): the Group headers toggle with its drag-scope hint, the Show graphs toggle (the same `graphs` field the Panel metrics tab edits), one box per source. The VIEW menu's Panels group keeps only the panel on/off checkboxes; a hidden panel has no head, so its settings cannot live there.
- `GET`/`PATCH /api/metric-collectors/ui`: written on change only, seeded at the first open from the newest layout of another workspace of the same project, never written on close; the panel is on by default for a workspace with no saved layout.
- The metric `state` is set by the script, which may read its thresholds from an optional `thresholds` object of `manifest.json` (the bundled `host-metrics` does).
- The browser colors a text value as a chip and tints the whole row or tile of a number (`lv-ok|warn|bad` class, warn and crit backgrounds, only on a fresh card).
- The level word, Warning or Critical, is in the row `title` and `aria-label`, a null value shows "no data".
- A failed collector has no card (it lives on the header chip, a button that opens the collector selected in the collectors dialog); a stale one keeps its card with the tooltip "Showing last values".
- The section header counts failed, critical, stale and warning parts (the failed chip opens the collector; below a 520px `#panels` container they collapse into one "N issues" chip).
- An "N hidden" link and the Panel metrics button open the Panel metrics tab, and Panel metrics and the gear leave a folded header.
- Cards lay out as tiles from a 640px container (min tile 180px, the wide breakpoint every panel shares); every tile sits on one fixed height tier (91px), a text tile clamps to two lines (the full text in the tile title and the More popover), and the More button rides the head's empty value slot with its full frame. With graphs off every tile sits on one fixed 40px tier instead: the head row is the whole tile, a text tile one single line in the value slot (the full text in the tile title).
- A drag reorders cards by their top-rule grip and tiles by drag or Alt+Arrow (`metrics-drag.js`); the drop lines paint 6px outside the boxes, in the list margins, and a point there resolves to the edge of the card it belongs to (`listMargins`), so the line's own spot takes the drop; a tile never crosses cards, and its mark clears over the gap instead of lingering as a dead strip.
- A hovered sparkline shows the nearest point's value and time (`pointTime` falls back to the poll period when a sample carries no time) and a clamped text tile opens its full text in a popover.
- `jarvis metric-collector-check <folder>` runs the loader and one poll without a server.

**Pipeline panels.**

- One panel per pipeline: `panelId` `pipeline:<pid>`, kind `pipeline`, title `<pid>`, built by `panelViews()` in `src/pipeline/pipeline.ts` (pure) from the pipeline state.
- `data = {pid, status, note?, pool, poolMax, goal, escalateTo, done, skipped, queued, queuedNext, total?, inFlight, retrying, escalated, items, finished, finishedCount, queueIds?, flow?, autoscale?, columns?}`.
- `columns` is `{key, label, check, field}[]` from the spec's `checks`, present while the pipeline has not ended.
- `panelCounts()` makes done, skipped, queued (the list items not added yet plus the `@add` items waiting in the queue; 0 once the pipeline ended; with a numeric goal both together at most the goal minus done and in progress), queuedNext (the first three ids of that same list, in start order: the hand-added queue first, then the unstarted list items; `[]` once the pipeline ended) and total (the list items plus the `@add` items; a counter or agent source has a total only while an `@add` item waits), the one place for the header and the finished-group label.
- The panel shows no spend, the budget stays in `pipeline_status` and the chat notices.
- An item is `{id, title, ticket?, state, step, attempt?, max?, link?, agent?, reason?, cut?, healed?, run?}`.
- `ticket` is the id to show: the explicit `ticket` field of the item, else the item id when the item has an http(s) link. The title is never read for a ticket and shows raw.
- `attempt` and `max` are set only from the second attempt.
- `healed` is how many auto-heals the item has taken (an `escalate.rules` entry with `to: step:<name>` rerun it): a `healed N` chip beside the attempt, and `renderStatus()` appends `, healed N` to the item's state cell.
- `step` is plain words (`Waiting on <runner source>` at a watch step).
- `checks?` is `{name, source, ref}[]` (the checks active at the item's step; `ref` is the rendered id).
- `run` is `{source, ref}` of the external id a watch step waits on, and `reason` is set for an escalated item.
- `items` holds the items in flight or escalated (at most 50, escalated first, then by start order).
- `finished` every done or skipped item, newest first (the full list, never a window: the Skipped and Done accordions of the dialog show everything).
- Badge `◐N` (warn) when items need the user, else `▶N` (active) while items run.
- `publishPipelines()` in `src/agents/agents.ts` calls `setPanel(panel, null)` (the `logData` argument `null` means nothing is logged), so pipeline moves never grow the log and a restart rebuilds the panels from the `pipeline_*` events.
- A panel of a pipeline that left the list is removed, and only the last 5 ended pipelines keep theirs.
- `createPipelines({changed})` calls `publishPipelines()` after every logged move.
- `publishPipelines()` registers no panel action handler: the pipeline controls are `/api/pipelines` routes (see HTTP API); a click needs no arbiter turn and the panel update shows the result.
- `queueIds` is the queue in order; the panel zone draws only the in-flight rows, never the queue or the finished items (the Pipelines dialog holds that detail; `queuedNext` feeds no panel UI).
- An escalated item of a spec whose `escalate.to` is `user` or `both` gets a `Decide` button in its row that opens the escalation dialog.
- A watched external id is still a row of the jobs panel (with `parent` = `itemKey(pid, item)`, which starts with `@pipelines:`), and stays in the watch list (`data.rows` of the jobs panel, so it is polled and persisted).
- But `badge()` skips rows with a `parent` and the Jobs panel in the client neither lists them nor counts them in its summary.
- The client (`public/js/panels/pipeline.js`) has `buttons()`: Pause or Resume (`b:toggle` focus key) and, while the section is open, the pool stepper (`.pn-step`, styles in `blocks.css`) plus the amber `Auto` hand-back button while a manual value suspended autoscale.
- A manual step turns the stepper block amber, `poolStepper()`.
- While autoscale owns the pool the stepper label carries a cyan `AUTO` tag (`.pn-auto`, title "Autoscale owns the pool"), gone once a manual value is pending or has suspended it and absent for a spec without `pool_autoscale`.
- All go through `/api/pipelines/<pid>/<action>`, are disabled while their request runs (a module-level `busy` set, redrawn through the current panel entry because an update may replace it) and show the server text in a toast on an error.
- `body.js` sets `data-status` on the section for the paused look (which also dims the progress bars of in-progress items).
- The summary keeps the order `summary()` returns: `N needs you` first, then running, queued, done, `paused`, skipped, total and the goal.
- Every chip renders while the head row has room, and only the tail that genuinely does not fit folds into one `+N` (`fitSum()` in `body.js` measures the laid-out row after placement and on every resize; the `+N` chip's title holds the folded text, the row's `title` the full text).
- There is no pool chip, the stepper shows the effective value (its title says `draining` while more items run than the pool).
- The section header folds like every panel; a quiet `Pipelines` button in the header row opens the Pipelines dialog at this pipeline (`ui.openPipelines(d.pid)`).
- It draws one `li.jr.pi` per item, a Jobs row (`.l1`/`.l2`, the status bar, `progCell()` and `.dur` shared with `jobRow()`, so the Jobs panel too shows seconds under a minute, `0m 42s`, and ticks those every second).
- `data-state` = the item state and `st-<job state>` for the bar (escalated `waiting`, done or skipped `done`, a cut item `unknown`, at a watch step the state of the run, else `running`).
- It takes the run's step, progress, time and link from that jobs row (`watchedRun()`).
- It renders the reason of an escalated item in `.pwhy` (on the Title cell's one line after the title, clipped with the cell's ellipsis the same way as a failed run's error in `.err`).
- An escalated row names its step in the Step cell, never the words `needs you`.
- The row builder is `itemCells()`, exported for the Pipelines dialog.
- Cells: ticket (`.ptk`, empty when the item has none; with `.pt` and `.dur` in `.l1`), step (`.pst`, plain text, never a link), retry (`.prt`, only from the second attempt), healed (`.prt`, only after an auto-heal), progress (`.prog`).
- Agent button or run id (`.pwho`; the whole run ref, cut with an ellipsis only when the room is short, with the label the source polled beside it in `.plab`, hidden when empty or equal to the item title or to the watch label).
- Title (`.pt`, the `minmax(240px, 1fr)` column: dim beside a ticket, the main text at full strength when there is none, so a ticketless title is never truncated into the 96 px ticket column).
- Layout: in a container of 640 px or more `ul.pn-list.pi-list` is a CSS grid (columns: ticket, step, retry and agent or run `auto` (each floor: its header label, so the columns hug their content), steps 80px, each check column `auto` (floor: its header label), title `minmax(240px, 1fr)`, time `minmax(max-content, max-content)` (content-locked, so a narrow dock scrolls instead of cutting the one-line time), then the pinned action slot and the column button).
- Each `li` is a subgrid, `.l1`/`.l2` are `display: contents` as in Jobs.
- The widths are defaults, a drag or a stored width overrides them, the zone body scrolls sideways with nothing sticky and a cell clips its content instead of painting over its neighbour.
- Below that the two lines of a narrow job row.
- Every column is in `COLS.pipeline`, so it has the shared resize handle and column header: see Panels below (`colHead()`, `colsApply()`).
- Several pipelines start folded (`collapsed`), an ended one folds itself.
- The queue line and the finished fold are gone from the zone (the dialog shows them), so the head chips carry the counts alone.
- Tests: `e2e/pipeline/pipeline-controls.spec.ts` (the controls, the actions and a restart), `e2e/pipeline/pipeline-panel.spec.ts` (screenshots to look at: `SHOTS_DIR=<folder> npm run shots:panels`) and `test/pipeline/pipeline.test.ts` for `panelViews`.
- `data.specVersion {started, current}` is set only while the run started with an older spec format version than Jarvis writes (also once ended); the UI shows it as a `spec vN` chip.

**Pipelines dialog (`public/js/pipelines-dialog.js`, `css/pipelines-dialog.css`).**

- The `Pipelines` button of a pipeline panel header opens the master-detail dialog (`ui.openPipelines`, `<dialog id="pipelinesDlg" class="dlg wide">`, list column 280 px; no Settings-menu or tab menu entry, not part of Settings).
- The footer holds only the hint "Every action applies at once; MANAGE stages a batch until its Confirm", no Save.
- The list (from `GET /api/pipelines`, refetched at most every 2 s while the dialog is open) holds the running pipelines as `mdRow`s (state chip, an amber "N need you" chip) under the cap "Pipelines".
- Then the catalog under "Start a pipeline": one plain `mdRow` per spec (no Start on the cards: the state action lives in the head band of the selected detail), valid specs first.
- An invalid spec after them, grey with chip "Invalid" and a one-line reason that names the file only (the full text stays in the `title`), and the specs whose `globalEnabled` is false in the lower sublist "Disabled everywhere" (grey).
- A catalog over the list cap ends with an "N more not listed" line.
- Clicking a catalog row shows its detail: the head band's flush-right START (disabled with title "Invalid spec" on an invalid spec, with the disabled-everywhere message on a turned-off one), the reason or description and the `switchRow` "Disabled everywhere".
- The switchRow PATCHes `/api/pipelines/settings` at once (note "Saved") and the row moves sublist on the next refetch.
- A spec's own detail keeps this single form, no tabs.
- The detail of a running pipeline: the head band holds the h4 pid, the state chip and the flush-right state action (Pause while running, Resume while paused, none once ended, `--pl-row-h` quiet button, `margin-left: auto` puts it flush right and vertically centered), the full pause note under it.
- Then three top-level tabs in the app tab style, RUNS | MANAGE | SPEC (`plView`, per pid for the open session, a fresh open starts on RUNS).
- RUNS: the step tabs ("All (N)" with the queue counted in, one tab per flow step with its row count in parentheses, zero counts hidden, a cyan dot before the current step).
- A click filters every section of the list to that step, "All" resets it, there is no separate note-and-clear row.
- The "Needs you" blocks (one per escalated item: id and title, the reason, the who-decides line and the shared `answerBox()`).
- One scrollable table list (sticky Item / Step / Title / Time header, a flat 2 px status bar on each row, the mono cyan id middle-truncated with the whole id in the tooltip, the attempt appended to a retry's step, the elapsed time of a watched run right-aligned) folded into an accordion of four sections.
- Running (open by default, holds `Add next from queue`, armed "Confirm?" while paused).
- Queued (collapsed, its first six rows, an "and M more" line, Show all / Show less).
- Skipped and Done (each collapsed, the finished rows grouped from `d.finished` by state, never merged; the panel payload carries the full finished list, so every section shows all of its rows, no truncation).
- The step filter empties the queue (a queued item sits at no step).
- MANAGE: the pool line "Pool: auto" or "Pool: manual" with the stepper (the single carrier of the pool number), the Auto toggle (`aria-pressed`, only a spec with `pool_autoscale`, `{auto: true}` hands the pool back) and the limits text from the overview fields `autoscale {min, max}` and `poolMax`.
- A spec with `pool_autoscale` also shows the "Pool autoscale" section (the shared `sec()`/`se-row` dlgkit pattern the Metric collectors Settings tabs use, reached by the `#pipelinesDlg` entries of the `:is()` lists of dlgkit.css and metric-collectors.css): title and caption left, five label-left field rows right.
- Every one as the `numwrap` 84 px box with the muted unit "s" inside and the `pchip` presets 60/120/300/900, min, max, on grow and on shrink the compact `pn-step` stepper (one formation for the whole section, on shrink the bottom row), the label track shrunk to 56 px and a 10 px gap so the short labels sit close.
- No hold row: the caption carries the "0 holds it" rule.
- Every control stages into a per-pid draft, a bad value refused with the bound named.
- A row whose shown value differs from its effective one is amber with its hint naming the value it differs from: the effective value of a staged edit, the spec value of a stored override.
- The metric targets: the effective list as rows with a live value chip and a remove x inside the `pl-mg-box`.
- Then "+ Add target" as its own quiet row 10 px below the box unfolding the installed collectors of this workspace, each expanding to its live rows from the `GET /api/metric-collectors?ws=` payload.
- Picking a row stages the whole metrics list, the floor of 1 and the cap of 10 are the spec schema's own, a collector may appear twice with two different actionRows.
- The fact strip "Pool N sits above autoscale max M" (the house warn material, olive fill with the 2px amber left edge, one sentence and no buttons, while the pool sits above the shown max, draft included).
- The overrides footer, while a batch is staged: the count of staged fields, a Confirm that applies the whole batch - one manage patch plus one pool call when a pool value is staged - and a Revert that drops the draft back to the effective values.
- With no batch: the count of fields that differ from the spec and, while an entry is stored, one Revert that clears the whole entry.
- The footer also appears for a plain spec while a pool value is staged.
- A pipeline that has ended shows only "The pipeline has ended. Start it again from the list.".
- SPEC: read-only, one block per flow step in the order the server walks from start (name, kind, every `on` target, the exhausted route, the checks).
- Then the pool_autoscale config with the effective values and an "overridden" marker on every field the workspace entry changes (`autoOverrideDiff`).
- One section break (the md-detail 14 px gap) under the steps and the first metric target value on the "metric targets" label's own line (`pl-spec-m` rows only for the second and later targets); no inputs.
- An open without a pid auto-selects the pipeline with items in flight, else the first running one, else the first startable spec, and a pipeline opened from its panel stays on it.
- The step tabs and the queue read two additive payload fields, `stepName` (the raw step behind the "Waiting on X" / "In line for X" wordings) and `queueAll` (every waiting id with its title; `queueIds` holds only the hand-added ones), which the dock panels never read.
- The MANAGE and SPEC views read the overview entry's `defaults` (the effective autoscale, `effectiveAutoscale`) and `overrides` (the stored entry, present only when one is stored).
- The answers are one shared `answerBox()`: five equal buttons in one row with their hints as hover tooltips of the house `.cf-tip` pattern (Retry, Skip, Move to a step, Mark done with its note input and Done, Rerun).
- Move to a step and Mark done replace the row in place at the same height, and the move box restores the five answers on Cancel or a scoped Escape (the dialog stays open).
- Redraws are keyed (`sync()`): the rail, the detail pane, the list and every section keep their nodes while their signature holds, so scrolls, an open select and the focus all survive a tick.
- The escalation dialog (`ui.escalateItem`, `<dialog id="escalateDlg">`, `min(720px, 94vw)`) shows one item: title "<item> needs you", subtitle "pipeline <pid>, step <step>", the reason, the who-decides line and the same `answerBox()`.
- Its only close controls are the head cross and a small quiet Close in the footer, and after it closes the focus returns to the row's Decide, or to the section header when the answer removed the row.
- Tests: `e2e/pipeline/pipeline-dialog.spec.ts` (frame, the head-band state action, invalid specs, Disabled everywhere, answers, add-next, pool, auto-select, step tabs, queue Show all, escalation dialog).
- `e2e/pipeline/pipeline-manage-geometry.spec.ts` (the raster geometry of the rework: stepper cells and number boxes, the hover highlight that must span its whole cell and the tab bars' single bottom line, against screenshots, `e2e/raster.ts`).
- `e2e/pipeline/pipeline-manage-batch.spec.ts` (the batch: no write while staging, one manage patch and one pool call on Confirm, the pool-above-max strip) and `e2e/pipeline/pipeline-controls.spec.ts` (the `/api/pipelines` routes, auto-reload, next, autoscale).

**Pipeline checks (UI).**

- A spec `checks` block makes `PipelinePanel.columns` (`{key, label, check, field}[]`, spec order) and `PanelItem.checks`.
- The check rows are rows of the pipeline's own poller with `parent` = `@pipelines:<pid>/<item>` and `check` = the check name (`Row.fields` holds the free cells): they are in no jobs payload, shown or logged.
- Check rows are shown but not written to any event log (the poller's sink keeps nothing).
- `Row.every` (seconds, from the spec's `every`) paces a check row: the poller runs it when `max(pollS, every)` has passed since its last poll (`nextCheck`, in memory), and `hasWork()` tells whether anything is left to poll.
- The live values ride the pipeline panel payload (`PanelItem.checks[].row`, joined at publish time from the poller through the `runRow`/`checkRow` deps), so a value change repaints the panel on its own panel event; the kind needs no `deps` cross-read.
- Client: `colsFor(kind, data)` in `public/js/panels/columns.js` returns `COLS[kind]` plus one dynamic column per entry of `data.columns`, key `c-<check>-<key>`, `def: 'auto'`, cells found by `[data-ck="<key>"]`, inserted before `title`.
- Its hide rule is added to a style sheet the first time the key shows up (the keys are not known at load).
- `updateBlock()` (`panels/body.js`) builds the column list per redraw and rebuilds the resize handles when the key list changes; saved widths, order and hidden names of columns that left the spec are ignored.
- `checkCell()` in `panels/pipeline.js` writes text only (`textContent`, the label as `data-label` for the narrow layout, where a CSS `::before` shows it); a dash and a title give the reason when the row is missing, stale or lacks the field.

**Runner sources (`src/runners/runner-sources.ts`).**

- One registry for the server (`registry()` in `agents.ts`), folder `paths.sourcesDir` of `runners.json`. Rules, files and approval are specified in [RUNNERS.md](RUNNERS.md).
- `propose_runner_source` copies the folder into `runner-source-staging/`, runs nothing and emits `runner_source_proposed`.
- The card posts `/api/runner-sources/approve` or `/api/runner-sources/reject`, which install or drop the snapshot and emit `runner_source_decided` and a `[runner sources]` note to the arbiter.
- A global memory promote stages its copy the same way (see Agent memory): the Questions dialog's promote pane posts `/api/memory-promotes/approve` or `/api/memory-promotes/reject`, which execute or drop the staged copy and emit `memory_promote_decided` and a `[memory]` note to the arbiter of the staging workspace.
- `env.set` refuses `PATH`, `PYTHONPATH`, `NODE_OPTIONS`, `LD_PRELOAD`, `LD_LIBRARY_PATH` and more (list in RUNNERS.md); the location rules cover `args` entries and absolute `env.set` values as well as `command`.
- A stale hash is 409. `jarvis runner-check` runs the same loader and runner without a server.

**Runner cancel.**

- An optional manifest member `cancel: {command?, args}` (`parseCancel()` in `runner-sources.ts`: `{id}` once, no `{ids}`, `command` defaults to the manifest command; location rules cover it) lets `jobs.cancel(source, runnerId)` run `runCancel()` for the item id of that runner.
- Argv from `cancelArgv()`, which reuses `buildArgv()`; env, cwd and timeout as a status call; output parsed by `parseCancel()` in `runner-process.ts`: `{schema: 1, id, ok, state?, error?}`.
- `cancel()` refuses before running anything like `watch` does (`check()`: jobs on, enabled, approved, unchanged hash) plus a runnerId that is not a row of that source in this workspace (404, nothing runs; another source's or workspace's runnerId is refused the same way) and no `cancel` member.
- It bypasses the queue; `runCancel()` logs `runner cancel`.
- Then it calls `onCancel` (in `agents.ts`: `emit('runner_cancel_requested', ...)`) and polls that source.
- Callers: the arbiter tool `cancel_runner` and `POST /api/runners/cancel` (`cancelRunner()` in `agents.ts`).
- No poll and no `runner-check` ever runs it (the check prints the argv).
- `runnerSourceList()` sets `canCancel`; `list_runner_sources` shows it, with `mode`, `restartPolicy`, `queueTickS` (effective), `idPattern`, `needs`, `pollS` and `maxIds`.

**Open items (`src/notes/openitems.ts`).** Panel `open-items`, kind `checklist`, fed by `workspaces/<id>/open-items.md`; read-only. Schema, source, caps and prompt gating: [NOTES.md](NOTES.md#open-items).

**Prompt gating.**

- `agentOptions()` appends to the arbiter prompt only: `jobsPrompt(notes)`, `metricCollectorsPrompt(notes)`, `pipelinePrompt(notes)`, `openItemsPrompt(notes)` and `logistsRoster(squad, overrides)` (one line per logist of the active squad that is not disabled for the workspace: id, description, mode, tools; nothing when the squad has none, so a context reset does not erase the roster).
- With `enabled: false` in `runners.json` there is no jobs text, no jobs tool and no timers.
- With jobs on and no notes folder the arbiter gets `JOBS_RULES` plus one sentence that building a runner source needs a notes folder; with one it gets the offer text (read `runners.md` first, ask once, spawn one builder agent with the template path) and `propose_runner_source`.
- The pipeline prompt is gated by the pipelines config; without a notes folder it has the rules but not the spec-writing instructions with the `templates/pipelines/SKILL.md` path.
- The open-items prompt rules are in [NOTES.md](NOTES.md#open-items).
- `deliver()` also puts one `[open items check]` line (from `lintOpenItems()`, hinted again only when the issue list changed) in front of the arbiter's next message.
- The hint is added to the text pushed into the session, so the logged `routed` event does not contain it.

## Connections and squads

A **connection** says how agents reach an LLM: the built-in Anthropic login (no connection) or a gateway such as LiteLLM. A **squad** says how the arbiter and its agents of a workspace run: the role pool, the logists, the cost ceiling. The user-facing page for both, with the field rules and examples, is [CONNECTIONS.md](CONNECTIONS.md); the schemas are `src/agents/connections.schema.json` and `src/agents/squads.schema.json`. The code is `src/agents/connections.ts` (the connection store, `testConnection`), `src/agents/squads.ts` (the squad store, `resolveSquad`, CRUD, the delete guards), `src/agents/logists.ts` (the logist lifecycle) and `src/agents/agents-roles.ts` (role resolution); `agents-squads.ts` holds `setWorkspaceSquad`. The UI is the **Connections...** and **Squads...** entries of the Settings menu (the role and logist cards carry a Disabled switch, a disabled collapsed row greys with a Disabled tag, and the logist card has a DUPLICATE AS ROLE button), the **Squad...** entry of the tab menu, the Members tab of Workspace setup (a Follow / On / Off segmented control per member) and the `via <squad label>` label at the bottom left.

Naming: the UI says **Runner sources** for the status scripts of the jobs panel and **Connections** for LLM access. In code the first are `runnerSource*` (`src/runners/runner-sources.ts`, `/api/runner-sources`) and the second `Connection` / `connectionId` (`src/agents/connections.ts`, `/api/connections`). The word provider is not used for either.

- **Store.**
  - `connections.json` at `$XDG_CONFIG_HOME/jarvis` (mode 0600, read at every call, never cached) holds `{version, claudePath?, login?, connections: [{id, name, baseUrl, apiKey, harness, models, effortMap?}]}`; a model entry carries `capabilities` (vision, websearch), optional `label` (display name for the UI), optional `contextWindow`, optional `reset` percents and optional `pricing`.
  - The top-level `login` record (key `''`, the built-in Anthropic login) holds `effortMap` and the full model catalog (`models`: full model entries, the same ModelEntry type a connection uses); it is never a Connection and `resolveConnection(undefined)` keeps meaning "login, no connection" (unit-tested invariant).
  - A boot seed adopts haiku, sonnet, opus plus every model string the squads file names under no connection while the catalog is empty; an absent or empty record enforces nothing.
  - `squads.json` at `$XDG_DATA_HOME/jarvis` (plain data, auto-created from `templates/squads/squads.example.json`) holds `{version, defaultSquadId?, plugins?, logistIdleTtlMinutes?, maxLiveLogists?, agentIdleTtlMinutes?, mcpServers?, squads}`.
  - Both validate at boot (before listen) and at every write: a must-have fault is a plain message, refused or fatal; a missing connections file is fine (login only).
- **Key handling.** The API and UI never return the key (`hasKey`, `keyTail` of the last 4 characters); an update with an empty key keeps the stored one. The key appears only in the env of a session and in the `Authorization` header of the test request; test results and error texts have it replaced by `***`. Events, `events.jsonl` and `server.log` never carry it.
- **Env injection.** `session()` and `probeSquad` call `withConnection(env, SETTINGS, c)` at every start: a connection sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ENABLE_TOOL_SEARCH=true` in the process env and in `settings.env` merged over the user settings, after removing every `ANTHROPIC_*` variable, `CLAUDE_CODE_OAUTH_TOKEN` and every `CLAUDE_CODE_USE_*` from both copies and dropping the user `apiKeyHelper`. With no connection (Anthropic login) env and settings are exactly the user's.
- **Which squad.** `WorkspaceMeta.squadId`; resolution: own id, else `defaultSquadId`, else the first squad; an unknown id counts as no choice. Each session remembers the connection it started under (`Agent.connection` = `connectionKey()`, `id|baseUrl`, carried by the `session` event): `session()` drops a `sessionId` whose stored key differs from the resolved one, so a transcript id is never sent to another endpoint. A squad change (`setWorkspaceSquad`, `PATCH /api/workspaces/squad`) restarts the sessions of the workspace with a note naming the squad and logs a `squad {squadId}` event, which `restore()` rebuilds the assignment from.
- **Squad edits while the server runs.** A session reads its squad once, at session start (the role list of its spawn tool description, the arbiter's logist roster in its prompt), while spawns resolve roles from the file live. So an edit of `squads.json` (a Squads dialog save or a disk edit; the store is re-read at every call) is told to the arbiter and the leads of every workspace whose resolved squad changed: `deliver()` compares the JSON of the resolved squad with the agent's last message (`Agent.squadSeen`) and prepends a `[squad]` note that names the file to reread. The first message only sets the baseline, nothing changed means no note, and a workspace on an untouched squad gets none either.
- **Disabled members.** A role or logist may carry `disabled: true` in the squad file; `WorkspaceMeta.memberOverrides` (`PATCH /api/workspaces/members`, the Members tab of Workspace setup) holds the per-workspace word over it: `'on'` or `'off'` by member id, an absent id follows the squad flag. `memberEnabled` (squads.ts) resolves the chain and every refusal point checks it live, so a save needs no restart: `resolveSpawn` and the role list for a role (the pipeline step spawn and the role resolution of a spawned agent go through `resolveSpawn` too), `send_to_agent` and `stop_agent` for a logist, the arbiter's roster for a logist. Disabling never stops anything: a logist registry entry with a live session stays until the session stops on its own, and `pruneLogists` releases only members dropped from the squad.
- **Changing a connection in use.** `changingConnections()` (wraps `/api/connections/update` and `/api/connections/delete`) compares the resolved connection key of every workspace before and after; only a workspace whose key changed restarts. The UI asks to confirm first. `restartSessions()` clears every `sessionId`, stops working turns and posts a notice in the arbiter chat. The next message starts a fresh session. Files and worktrees stay; the conversations do not.
- **Model re-lift.** A model change underneath live sessions must reach them, or they keep the model they were spawned with forever. Two writers trigger it, both through `reliftCore` in `createWorkspace` (a chained task per workspace): a squads file edit that changes the model id of a role, a logist or the arbiter block (`squadModelChanges` computes the diff, `/api/squads/update` runs it; an explicit `/config` model pick of the arbiter is never touched, an agent spawned with a model override only re-lifts when it ran the old id), and a login model swap (below). Every affected session stops the way a `stop_agent` does (a working turn is interrupted with its cost, the worktree and the entry stay), the saved `sessionId` is dropped (a `session` event with no id) and the entry's model is rewritten (a `config` event), so the next send or spawn starts a fresh session on the new model; a live logist flips its registry entry through the same `requestStop` the tool uses, so the entry and its worktree survive for the respawn. Nothing is lost beyond the session context: worktrees, task memory folders and the squad config survive. The arbiter of each workspace is told in its next message (the `journalNote` pattern, never a wake of its own): a `[model change]` note names every re-lifted agent and why. Hand edits of `squads.json` while the server runs do not re-lift; the next natural session start picks the new model up.
- **Login model swap.** A login model id edited in place in the Connections dialog is a swap: the save body carries `swaps: [{from, to}]`, the UI shows the `#choice` confirm first (the squads, roles and logists naming the old id, and what happens to their running sessions), and `updateLoginSettingsWithSwaps` (agents.ts, behind `/api/connections/login/update`) runs the whole change: the catalog write with the REMOVE guard exempting the swapped ids, `swapLoginModels` rewriting every no-connection arbiter, role and logist reference in `squads.json` in one validated write, then the re-lift of the sessions on the old ids. `loginSwapsOf` (connections.ts) keeps only the effective swaps: a from-model that leaves the catalog for a to-model that stays, so the list cannot smuggle a dangling reference past the guard. A bare remove of a model a squad still names stays refused.
- **Delete guards.** A connection delete is refused while any squad arbiter, role or logist names it (`guardConnectionDelete`, run in `removeConnection` before `deleteConnection`, the message lists the squads with their arbiter, roles and logists) and while a live workspace names it (the workspace guard in `deleteConnection`). A squad delete is refused while a live workspace uses it (the message lists the workspace names) and for the last squad. Deleting the default squad clears the mark.
- **Logists.** The logist registry (`createLogists`, one per server) wires `send_to_agent` and `stop_agent` to logist ids of the workspace's squad before their own agent lookup.
  - A send spawns (or respawns through the stopped entry and its worktree) or reuses the live session; a logist of mode `fresh` never reuses: every send stops the live session first, then respawns, so each message gets a fresh SDK session. A stop goes through `requestStop` so the registry entry dies. A respawn re-syncs the entry's model, effort and step prompt with the current def (a `config` event carries the new ids; a squads file hand edit reaches the entry this way), while a live reused session keeps its model by design.
  - An entry whose workdir is gone from disk (the folder and its branch deleted by an outside cleanup) is healed instead of refused: the respawn and the send's workdir check (`needWorkdir`) make a fresh worktree and branch from the same path a fresh spawn takes, check out a branch that survived the folder so its committed work is kept, and re-register the path with `-f` when its git registration went stale with it. Other agents' data is never touched; when the heal itself fails, the plain no-workdir error stands.
  - The idle sweep runs every 30 s and refreshes the TTL and cap knobs from the squads file first; it never throws (a per-entry stop that cannot run, and any failure around it, is caught and logged, and the entry is dropped so its cap slot frees).
  - The registry is reconciled when ownership changes: a squad switch (`restartSessions`), an archive and a logist dropped from the squads file (`pruneLogists`, run by the idle sweep and the squads write routes) release the entries the workspace owns, live or not (`release`); `spawnLogist` releases a stale entry of another squad with the same logist id, while same-squad entries of other workspaces are legitimate (a workspace-scope logist has one live entry per workspace).
  - Logist ids are the agent ids, shared by every workspace of the squad, so `byAgent` and the pump's turn markers take the workspace and the pump passes its own; `logistMcp` resolves per workspace too.
  - Logist agents carry `logist: true` on the agent entry (the marker survives a released registry entry; tidy and `list_agents` read it, never the registry); `deleteAgent` refuses a logist that still has a registry entry, pointing at `stop_agent`.
  - Every logist starts lazily on its first message, whatever its mode; a logist of mode `alwaysOn` is never stopped by the idle sweep.
  - A logist's finished report goes to the arbiter of the workspace that sent the message the turn answers, not to the owner workspace's arbiter: every push of the session records the sender workspace and every result consumes the oldest one, so concurrent senders of different workspaces each get their own reply (a server-scope logist is one session; its agent entry lives only in the owner workspace, so the sender's `list_agents` and `read_agent` do not see it there).
  - `restore()` adopts the logists that were live. `list_agents` marks logists. Design: [CONNECTIONS.md](CONNECTIONS.md#logists).
- **Health dot.** Outcomes are keyed by the connection of the session (`recordOutcome`); the dot of the status bar shows the key of the open workspace's squad connection, from real runs. The explicit click probe (`probeSquad`, `POST /api/connections/probe {ws}`) runs one maxTurns-1 no-tools call through the squad's searcher role (else the first role) and records its outcome like a real run.
- **Models.** Claude Code officially supports only Claude-named models through a gateway; other names may work, with no guarantee.
- **Tests.** `test/agents/connections.test.ts`, `test/agents/squads.test.ts`, `test/agents/logists.test.ts`, `test/agents/squads-messages.test.ts`, `test/agents/logists-wiring.test.ts`; e2e: `e2e/agents/connections.spec.ts`, `e2e/server/squads.spec.ts`, `e2e/agents/logists.spec.ts`, `e2e/agents/logist-always.spec.ts`, `e2e/agents/squad-cost.spec.ts`, `e2e/server/api-routes.spec.ts`, `e2e/agents/squads-config.spec.ts`. The e2e servers get their own `XDG_CONFIG_HOME` and throwaway `XDG_DATA_HOME` (`playwright.config.ts`, `e2e/write-squads-file.ts`), `npm test` too (`test/setup-env.ts`).

## Events

Everything visible goes through `emit(type, data)` in `createWorkspace`. The UI is a pure function of this stream. Every event also carries `at` (ms since epoch); events written before it existed have none, and the UI treats them as long ago.

| Type | Payload | Persisted |
|------|---------|-----------|
| `spawned` | `{agent}` | yes |
| `removed` | `{agentId}` | yes |
| `removed_cost` | `{usd}` spend of a turn that ended after its agent was deleted | yes |
| `status` | `{agentId, status}` | yes |
| `text` | `{agentId, text}` | yes |
| `delta` | `{agentId, text}` streamed text | no |
| `tool` | `{agentId, name, input, toolUseId}` | yes |
| `tool_done` | `{agentId, toolUseId, ms}` the wall time of one tool call, matched to its `tool` by `toolUseId`; `ms: null` marks a call that never finished (stop, abort, or a dangling call a crashed server left: `restore()` writes one per such call, once); adds no log line, it re-labels the tool line's duration in place (a tool without a `toolUseId`, from before the feature, renders no duration) | yes |
| `routed` | `{from, to, text}` a message between sessions, or from `user` | yes |
| `board` | `{n, from, to, text}` | yes |
| `board_removed` | `{ns}` note numbers taken off the board (`board_remove`); `restore()` drops them again | yes |
| `board_seen` | `{agentId, n}` | yes |
| `intercom` | `{n, fromId, fromName, text}` | yes |
| `intercom_seen` | `{n}` | yes |
| `report_send` | `{file, mtime, path, title?}` a report file was sent to the user with the `send_report` tool: `file` is its path relative to the shared folder (the queue key), `mtime` the file's mtime at send time, `path` its absolute path, `title` the short label of the docs inbox row; `restore()` puts it back into the queue, so the docs inbox (`summary().reports`, `summary().reportFiles`) survives a restart, and a resend replaces its entry in place with the fresh mtime and title | yes |
| `report_seen` | `{file, mtime}` a queued report file was served to the user (chat link, embedded image, markdown viewer, an unread-row click, system open) and left the queue; `file` is its path relative to the shared folder, `mtime` the file's mtime at the serve | yes |
| `result` | `{agentId, text, costUsd}` | yes |
| `session` | `{agentId, sessionId}` (a reset or a model re-lift logs one with no id: the old session must not be resumed) | yes |
| `runtime` | `{agentId, model}` | yes |
| `config` | `{agentId, model, effort}` | yes |
| `squad` | `{squadId}` the workspace's squad changed (absent id = the file default); `restore()` rebuilds `meta.squadId` from it | yes |
| `context` | `{agentId, tokens, max, window, cap, soft}` context window use after a turn: tokens of the window from the model entry (`contextFigure` in `src/agents/reset.ts`, the session-reported max only as its fallback), cap its reset hard bound, soft the soft bound; also emitted live-only (never persisted) per top-level assistant message while a turn runs, with that message's usage | yes (the turn-end one) |
| `compacted` | `{agentId, trigger, pre, post}` the session was compacted (`manual` or `auto`); `{agentId, trigger: 'reset', pre, unhandled, handled}` for an arbiter reset, without `post` (the lists are clipped message texts for the seed resend) (see Arbiter context reset) | yes |
| `panel` | `{panelId, kind, title, data, badge?}` the whole panel; the last one per id wins on restore | yes |
| `panel_removed` | `{panelId}` | yes |
| `panel_status` | `{panelId, at, ok, error?, detail?}` freshness of a panel's source (a failed poll, an unreadable file); latest per panel is in the snapshot | no (snapshot only) |
| `runner_source_proposed` | `{name, hash, manifest, manifestVersion, files, report, note?, warnings, from}` an approval card; open ones are rebuilt by `restore()` and listed in `GET /api/runner-sources` while the staged copy exists | yes |
| `runner_source_decided` | `{name, hash, approved, reason?}` hides the card | yes |
| `metric_collector_proposed` | `{name, hash, manifest, manifestVersion, files, report, note?, warnings, dependents?, from}` an approval card (same shape as `runner_source_proposed`); `dependents {count, names}` (only when at least one pipeline names the collector) is the guard block the card shows above the buttons; open ones are rebuilt by `restore()` and listed in `GET /api/metric-collectors` while the staged copy exists | yes |
| `metric_collector_decided` | `{name, hash, approved, reason?}` hides the card | yes |
| `memory_promote_proposed` | `{name, hash, summary?, from}` a pane in the Questions dialog; open ones are rebuilt by `restore()` and listed in `GET /api/memory-promotes` while the staged copy exists | yes |
| `memory_promote_decided` | `{name, hash, approved, reason?}` removes the Questions dialog pane | yes |
| `runner_settings_changed` | `{name, queueTickS}` (queue tick override of a type, `null` = removed) or `{runnerId, source, id, pollS}` (tick of one runner, `null` = removed); informational, `restore()` and the UI ignore it | yes |
| `runner_cancel_requested` | `{source, id, runnerId, ok, state?, error?}` a cancel command of a runner source ran (tool `cancel_runner`); a refused request logs nothing; `restore()` and the UI ignore it | yes |
| `pipeline_started` | `{pid, name, spec, specVersion?, specHash?, file?}` a pipeline started; the spec snapshot is copied into the event; `specVersion` is the spec format version of the file (a log without it reads `spec.version`, or 1) | yes |
| `pipeline_reloaded` | `{pid, spec, specVersion?, specHash?, reason?: 'auto'}` the spec file was read again and the snapshot replaced; `reason: 'auto'` says the server applied a changed file on its own | yes |
| `pipeline_item_added` | `{pid, item, branch, agent?}` an item entered the pipeline at its start step | yes |
| `pipeline_moved` | `{pid, item, from, to, verdict, attempt, agent?, ref?, report?, signature?, costUsd?, note?, resolve?, heal?, retry?, rerun?, parked?, exit?}` an item moved between steps; `rerun: true` marks a resolve that starts a skipped or done item again; `heal: true` marks an auto-heal (an `escalate.rules` step rule reran the failed item into `to`, no escalation and no one asked); `parked` the agent that ended step `from` waits in that step's pool for the next item (its spend since the last charge in `costUsd`); `exit` the raw exit code of a script step's command (absent when it has none: a timeout or a failed spawn) | yes |
| `pipeline_rerun_queued` | `{pid, item, resolve, ref?, refReuse?}` a skipped item waits for a free pool slot to be rerun; it goes before the queue and the source | yes |
| `pipeline_rerun_dropped` | `{pid, item, note}` a waiting rerun could not start and was given up; the item stays skipped | yes |
| `pipeline_item_queued` | `{pid, item, pos?}` the arbiter added an item by hand; it waits in `queue` until `refill()` has room for it | yes |
| `pipeline_item_unqueued` | `{pid, item, note?}` the arbiter removed an item from `queue` before it started (resolve skip); it never existed in `items` | yes |
| `pipeline_source` | `{pid, agent?, exhausted?, costUsd?}` an agent source: with `agent`, an intake agent started; without it, the intake agent ended (its spend in `costUsd`); `exhausted` says no items are left | yes |
| `pipeline_dispatched` | `{pid, item, step, agent}` a queued item at a serial step got its agent: no attempt, no history, its place in the queue is kept | yes |
| `pipeline_agent_released` | `{pid, agent, reason: rotated\|item\|reload\|ended, costUsd?}` a reusable agent left the pool or was not parked (limits hit); the server stops it | yes |
| `pipeline_advanced` | `{pid, item, step, to, agent?, source: 'auto'}` the server moved the item itself (a step with `arbiter: false`): on a clean verified report (agent steps, agent named) or on the final status of a watched row (watch steps, no agent); a record that changes no state | yes |
| `pipeline_pool` | `{pid, pool, source?: 'auto', reason?}` the pool size set in the panel or written by autoscale; a manual event (no `source`) suspends autoscale of a spec with a `pool_autoscale` section; `reason` (autoscale only) says what held or shrank the pool, on the first tick of each hold episode | yes |
| `pipeline_autoscale` | `{pid, on}` the panel handed the pool back to autoscale (`on: true`) after a manual set suspended it; `on: false` is the same suspension a manual pool event causes | yes |
| `pipeline_stopped` | `{pid, reason: user\|goal\|exhausted\|budget\|paused\|resumed, note?, costUsd?}` the pipeline stopped or paused; `costUsd` is the spend of the agents the stop ended | yes |
| `ask` | `{reqId, agentId, tool, input}` permission prompt | no |
| `answered` | `{reqId}` | no |
| `ready` | `{}` sent by the server after the snapshot | no (SSE only) |

Non-persisted types are in `TRANSIENT`: replaying them would show stale typing or dead permission prompts. The `pipeline_*` events are folded back into pipeline state by `restore()` in `src/pipeline/pipeline-wiring.ts`; an event type the fold does not know leaves the state unchanged.

## Persistence and restart

All runtime data lives outside the repo in `$XDG_DATA_HOME/jarvis` (default `~/.local/share/jarvis`):

```
jarvis/
  workspaces.json              # list of active workspaces (WorkspaceMeta[], each with squadId)
  squads.json                  # the squads store (roles, logists, ceilings), auto-created from the example; see [CONNECTIONS.md](CONNECTIONS.md)
  notes-owner.json             # notes file claims for the notes commit: [[absolute path, workspace id]]
  recent.json                  # recently used project and notes folders: {project: {path: ms}, notes: {...}}
  runner-sources.json               # runner source approvals: {name: {sha256, approvedAt, files}}
  runner-settings.json              # per runner source, each map only when non-empty: {queueTickS: {name: seconds}, pollS: {name: seconds}, keepLogs: {name: 10|50|200}, globalEnabled: {name: false}} (only false is stored)
  runner-source-staging/<name>-<hash16>/  # snapshots of proposals
  runner-source-old/<name>-<date>/  # versions a newer approval replaced
  metric-collectors.json       # the metric collectors config (schema 1), validated at server start
  metric-collector-settings.json  # per collector, each map only when non-empty: {showMode: {name: {metricId: always|off}}, globalEnabled: {name: false}} (only false is stored)
  pipelines.json               # the pipelines config, validated at server start (src/pipeline/pipelines-config.schema.json)
  pipeline-settings.json       # the "Disabled everywhere" flag of pipeline specs: {globalEnabled: {name: false}} (only false is stored)
  metric-collector-sources.json     # metric collector approvals: {name: {sha256, approvedAt, files}}
  metric-collector-staging/<name>-<hash16>/  # snapshots of collector proposals
  metric-collector-old/<name>-<date>/  # collector versions a newer approval replaced
  server.pid, server.log       # the pidfile is written by bin/jarvis.mjs and by the server itself (also at a soft restart handoff); server.log keeps 2 runs of history (.1, .2)
  runners/<runnerId>/          # daemon state of one runner (pid, proc.json, lock, status.json, stderr.log)
  runners/<name>/runs/         # run logs of runner source <name>: <runId>.log plus index.json (newest first)
  metric-collector-samples.jsonl    # one line per good collector poll, retentionHours (default 24 h), shared by all workspaces, pruned by safe rewrite (not the event log)
  command-durations.jsonl         # one line per completed Bash tool call of any agent, shared by all workspaces: {t, key, project, durS, ms} with only the normalized key (never the raw command line), 30 days and newest 50 per key, pruned by safe rewrite at server start
  workspaces/<ws-id>/
    events.jsonl               # the event log, the single source of truth
    metrics-ui.json            # the Metrics panel layout of this workspace (written on change only)
    pipelines/                 # the pipeline spec catalog of this workspace (<name>.yaml)
    arbiter/                   # the arbiter's empty cwd
    parked-workdirs/           # only inside archive: plain workdirs
    parked-ignored/<agent-id>/ # mostly inside archive: the files git ignores in that worktree, listed in <agent-id>.json
  worktrees/<agent-id>/        # agent workdirs (git worktrees or plain dirs)
  archive/<ws-id>/             # archived workspaces, same layout + meta.json
```

`restore()` replays `events.jsonl` into the `agents` map, board and `boardSeen`. A line that does not parse (torn by a crash or a full disk mid-append) is skipped with a warning, and a torn tail gets a newline so the next event starts clean. Agents that were not `stopped` become `idle`, because their processes died with the old server. The next message to an agent resumes its SDK session with `resume: sessionId`, so the conversation continues. Pending asks are lost on restart. The SDK stores sessions per folder, so the arbiter's `cwd` must stay stable; if it moved, a fresh arbiter is created. Agents that were mid-turn are recorded in `restartCut` and set `idle`: no report will ever come from them on its own. At boot the arbiter hears once, as one system note, of those cut agents that no pipeline restart note already covers (pipelines' intake and step agents get their own `pipeline_advance` notes); it is told to resume each with `send_to_agent` or stop it if the work no longer matters. Logists are left out of the note (their next send respawns a fresh session by design, there is nothing to resume) and so is a cut arbiter turn (its conversation simply continues with the next message).

**Soft restart.** `jarvis restart` with the server up calls `POST /api/restart` instead of stop + start (the CLI falls back to stop + start when the server is down or the route answers anything but 200, so a server without the route still restarts the plain way). The handler (`softRestart` in server.ts) runs on its own after answering `{restarting: true}`; every other command answers 503 while it runs, reads keep serving. It waits for running agent turns to finish, bounded by `JARVIS_RESTART_GRACE_S` (default 30 s, `0` cuts at once), then interrupts what is left the way `stopAgent` does (`cutTurns` in agents.ts: interrupt and not abort, so every cut turn still logs a result with its cost; the agent stays `running` in the log and the replay marks it `idle`). Agents waiting on an ask are left as they are. Then it runs the same runner shutdown a stop signal runs (kill_on_stop daemons die, survive daemons keep running and re-attach on the new server), and spawns `node src/server/server.ts` as a child with the listening socket passed as an inherited fd (`JARVIS_LISTEN_FD`): both processes share the socket, so the port never goes down. The child boots (replay included) before it takes over the socket, so no request lands on a half-loaded server; it signals readiness with SIGUSR2, the old process rewrites `server.pid` with the child pid, stops accepting, lets its in-flight requests finish and exits 0. If the child does not come up within 10 s the restart is aborted, the child is killed and the old server keeps serving, with its kill_on_stop daemons already stopped (the supervisor restarts them on its next tick) and its log already rotated (the old process keeps writing the renamed file). A new `server.log` is rotated as on start. The systemd scope of `JARVIS_LIMIT_*` is not re-applied across the handoff (one log line says so). A foreground server (`npm start`) also writes its own pid to `server.pid`, so `jarvis stop` works for it too.

`connections.json` (gateway connections, with API keys, mode 0600) is outside `$DATA` too: `$XDG_CONFIG_HOME/jarvis/connections.json`, and so is `pins.json` (the user's saved messages, one list per project (key = the normalized project path, not the notes path) and a global list for workspaces without a project, written through a temp file and rename; user config, not workspace state, so the event log does not carry it). The runner sources folder itself (`paths.sourcesDir` in `$DATA/runners.json`, example default `~/.config/jarvis/runner-sources`) is outside `$DATA`, and so is the metric collectors folder (`paths.sourcesDir` in `$DATA/metric-collectors.json`, example default `~/.config/jarvis/metric-collectors`).

`history` keeps the whole log in memory (entries with the line, the type and, for events that add a log line, the agents whose log shows it); each new SSE client gets a **slim snapshot** of it, then `ready`, then live events. The snapshot scales with the graph and Jarvis's own log, not with the history of every agent: it leaves out `panel` and `panel_removed` lines (`panels.snapshotLines()` adds the current version of each panel), keeps only the last `context` per agent, turns the last `result` of an agent other than Jarvis into `{type: 'result', agentId, costUsd, at, slim: true}` and its last `tool` into `{type: 'tool', agentId, name, at, slim: true}` (the node's label) and drops `text`, `tool`, `tool_done`, `result`, `compacted`, `routed` and `board` events that do not involve `arbiter` (`intercom` is Jarvis's). The UI fetches the rest with `GET /agent-log?ws=&id=` when the agent is opened (`{pos, events}`: that agent's log events and its `status` events, `pos` = log position it is complete up to). Live events carry `pos` (the log position after them, not persisted; `n` stays the note number of `board` and `intercom`); lines of an unloaded agent that arrive live meanwhile are kept with their `pos`, and `loadLog` appends those after `pos`, and drops live lines at or before it later (`a.pos`). `ready` calls `showLog` for the open agent, since a reconnect replaces the agent entries.

## Workdirs, git worktrees, deleting and archiving

`makeWorkdir(id, repo)`:

- `repo` is a git repo: `git worktree add -b jarvis/<id> worktrees/<id>`. When `repo` is another agent's worktree (its `cwd`, exact path match), the branch starts from that worktree's HEAD, but `a.repo` records that agent's `repo`, since archive and delete may remove the worktree first. Any other path, a linked worktree used as project included, is recorded as given. Older logs that name another agent's worktree as `repo` get that agent's `repo` when they are read (`spawned()`), without rewriting the log. Symlinked paths and agent worktrees of other workspaces are not matched.
- `repo` is a plain folder: used in place (no isolation).
- no `repo`: an empty `worktrees/<id>`.

**Dependency-folder seeding.** A worktree freshly made from a git repo (an agent's `makeWorkdir()` or a pipeline item's `itemWorkdir()`, never a found-again worktree) gets the repo checkout's dependency folders seeded into its own private ones (`seedDirs()` over the `SEED_DIRS` list in `src/agents/agents-worktree.ts`, today `node_modules` only): every file hardlinked (the same inode, no data copied), dirs fresh, symlinks recreated as they are (a relative target stays inside the seeded tree), so each worktree keeps its own folders, never a symlink, and the usual `[ -d <folder> ] || <install>` gate skips the install. A folder may join `SEED_DIRS` only when it is path-independent (no embedded absolute paths: npm's `.bin` links are relative, while a venv's console-script shebangs and activate scripts point back at the python of the checkout they were made in, so pip run from a seeded copy writes the checkout's site-packages) and not rewritten in place under normal use (`target` and `.gradle` share lock inodes and rewrite caches): `node_modules` qualifies, `.venv`/`venv`, `target` and `.gradle` do not; the cleanup twins iterate `SEED_DIRS`, so an extension cannot silently break worktree removal. Hardlinks share inodes: replacing or deleting a file in one worktree (rm, mv, `sed -i`, a package manager's reinstall) touches only that worktree, but an in-place rewrite of a seeded file (patch-package, a plain `>` redirect) writes the shared inode, which is also the checkout's copy and every other seeded worktree's. Skipped per folder when the checkout lacks it or the worktree already has it, a symlink included (never seeded through). A hardlink failure (cross-device, FS without hardlinks) falls back to a plain copy with verbatim symlinks; a copy failure, or an ENOENT mid-walk (the checkout being rebuilt right now), removes the partial seed and leaves the gate to the install. Seeding never fails a spawn and logs one line per folder; the cleanup paths already treat a seeded folder like a freshly installed one (an untracked dir is deleted before `git worktree remove`, which only drops the links).

**Logist workdirs.** A logist's folder is `worktrees/<logist id>-<hash8>` and its branch `jarvis/<logist id>-<hash8>`, the hash of the owner workspace id (the same pattern as `itemDir`), so two workspaces of a squad with the same logist id and the same git project never share a folder or a branch (a project that is not a git repo is used in place, so its workspaces still share it); the agent id stays the bare logist id. `branchOf` derives the branch from the worktree folder name, never recomputes it from the bare id, so entries written before the hash keep working. A server-scope logist has no worktree: its state is its MCP server, and its folder is `<workspace dir>/logists/<id>`.

Server-side git in a worktree never reads the worktree's own `.git` file: it is inside the agent's cwd, and an agent can replace it with a repo of its own, whose hooks, `core.fsmonitor`, filter drivers and other config would then run in the server process. `wtGit(a)` returns `--git-dir <common git dir of a.repo>/worktrees/<basename of a.cwd> --work-tree <a.cwd>`; the common git dir comes from `git -C <a.repo> rev-parse --git-common-dir`, and `git worktree add` names the admin dir after the worktree folder, which is the unique agent id. Every git call on a worktree (`workCommit`, `wtChanges` for the dirty checks, `commitWork` for the delete and archive commits, `wtIgnored` for the files git ignores) passes these. A replaced `.git` is then simply ignored, and `git worktree remove` refuses that worktree (`validation failed`), so the delete or archive stops after its commit, with nothing removed. `git worktree add` and `remove` run with `-C <a.repo>`. Tracked nested repos (submodules, or any gitlink an agent committed) would make `git status` and `git add -A` run git inside them, with their own config: `wtChanges` passes `--ignore-submodules=dirty` (a moved gitlink still shows) and `--untracked-files=normal` (a `status.showUntrackedFiles=no` config would hide untracked files, which `git worktree remove` deletes) and `addAll` excludes gitlinks from `git add -A` (`:(exclude,literal)` pathspecs from the trusted index). `git worktree remove` without `--force` refuses a worktree with populated submodules, so a gitlink left out of a save commit is never lost.

Repo choice: the arbiter's agents default to the workspace project folder; sub-agents default to their parent's repo, each on its own branch. A sub-agent in its parent's repo, or given its parent's worktree as `repo`, starts from `workCommit(parent.cwd)`: the parent's HEAD, plus one extra commit with its uncommitted work if there is any. That commit is built in a temporary index, so the parent's checkout and index stay untouched.

**Pipeline item worktrees.** A pipeline step with `workdir: item` (the default) in a workspace whose project is a git repo does not get a `jarvis/<id>` worktree. The item has one worktree, `worktrees/item-<pid>-<topic>-<hash>` (the hash of workspace id, pid and branch keeps two items from sharing a folder), on its branch `hatari/<topic>`, made by `itemWorkdir()` at the item's first such step from the integration branch `hatari/<pid>-fixes` and used by that item's step agents one after another (the pipeline guarantees the order). `spawnAgent` takes it as its `workdir` argument and sets `Agent.sharedWorkdir` and `Agent.branch`, both persisted in `spawned`. A shared workdir is never removed by an agent: `cleanupWorktree` returns early for it (so stop and `cleanup()` keep it), `deleteAgent` skips every dirty check and the removal and leaves it with its uncommitted files, and `workers()` lists one agent per shared folder, so archive commits, parks and removes it once and restore (`reattach`) adds it back on `Agent.branch`. The pipeline frees it only at the item's end (`done` or `skip`) with `removeCleanWorktree()` (the same checks as the automatic cleanup, never `--force`): a dirty one stays and the move reply says why; the branch always stays. An escalated item and a stopped pipeline keep their worktrees. Branch names: `hatari/<topic>`, a clash with another branch of any pipeline of the workspace, with an integration branch or with a branch git has adds `-2`, `-3` to the slug (names clash when one lies below the other, as `a` and `a/b`; after 1000 tries the pipeline pauses; `refill(st, at, other)`, so `demo-2` never reuses the names of `demo`). Without a git project the steps run as any agent does, with no item worktree and no collect step.

**Pipeline serial step.**

- `steps.<step>.agent.serial` makes a step a first-in-first-out queue with at most one agent; an item that escalates keeps its slot and its place at the head of the line while the step goes on working the items behind it, and a `resolve` back into the step puts it at the head again.
- Pure helpers in `pipeline.ts`: `queued()` (in flight, no agent, step is serial), `queueOf()` (in flight or escalated items at a step, by `entered`), `occupied()` (an in-flight item at the step has an agent), `blocker()` (the first escalated item at the step: any cause) and `dispatchPlan()` (per serial step, the head of the line, only while the pipeline runs and the step is free).
- An item entering a serial step carries no agent, so `apply()` skips `spawned++` for it.
- The new event `pipeline_dispatched {item, step, agent}` binds the agent later (ignored unless the item is in flight at that step with no agent) and counts the spawn, unless the agent was parked.
- In `pipeline-wiring.ts`, `dispatch()` runs at the end of `settle()`, so start, resume, reload, `advance` and `advanceSource` all reach it: it checks `capHit()`, calls `begin()` and commits the event; a cap or a failed start pauses with a note (`pipeline_stopped`, one `ESCALATE:`).
- `advance` starts no agent for a move into a serial step except a verdict back to the same step (a fresh `d.spawn`, as for any step), and a `retry: true` on an item in line is answered before the core runs (it settles).
- A resolve that enters a step is slot-neutral below the cap: an escalated item holds its pool slot the whole time it waits (counted by `heldSlots()`, at a serial step and at a plain one alike), so its resolve takes that slot back instead of demanding a new one. At or above the pool (`poolRoom()`, a pool lowered below the running items) the hard cap refuses it and the wiring queues it as a waiting rerun, exactly like a rerun of a skipped item.
- Only a rerun of a skipped or done item needs a free slot below the cap.
- `resolve skip` releases the held slot, and `refill()` can start a queued item on the same settle.
- `restartNotes()` adds one line per serial step with a plan.
- A reload removing `serial` while items are queued is refused.
- Tests: `serial:` cases in `test/pipeline/pipeline.test.ts` and `pipeline-wiring.test.ts`, `e2e/pipeline/pipeline-queue.spec.ts` and `e2e/pipeline/pipeline-serial-escalation.spec.ts`.

**Pipeline agent reuse.**

- A step agent with `reuse` (`steps.<step>.agent.reuse`, `reuseOf()` gives the limits, defaults 5 items and 80000 tokens) waits for the next item instead of stopping.
- State (all rebuilt by `apply()` from events, so restart-safe): `parked: step -> agent ids`, `served: agent -> item ids` (what `bindAgent()` records on every binding), `charged: agent -> usd` already booked.
- The controller decides in `advance()`, after the next step's agent is chosen and before the move is logged: it sets `pipeline_moved.parked` when the agent that reported is idle (`PipelineDeps.agentInfo`, `false` for an agent in `restartCut`).
- The move is no retry or resolve, does not go to `escalate`, does not end a `workdir: item` item and does not re-enter the same step (that gets a fresh agent).
- `parkLimit()` finds no limit (items, `ctxTokens` of the agent, usd, `pool` agents already parked at the step, live cap).
- The step in the current spec still asks what the agent was set up with (`matches()`: model, effort and `stepPrompt`; else the agent is released with reason `reload`, not parked).
- A limit logs `pipeline_agent_released` (`reason: rotated`) and stops the agent.
- `begin()` is the one place that starts a step agent (`settle()`, `advance()`, `advanceSource()`).
- `pick()` gives the parked candidates (a `workdir: item` step only the agent whose last item is the same item); an idle one with the model, effort and step system prompt of the step (`fits()`) gets `PipelineDeps.send()` (`sendToAgent`) with a header and the prompt, else `spawn()`.
- Binding a parked agent takes it out of `parked` and does not count in `spawned`.
- `capHit()` counts parked agents as live, except that `Move.reusable` and the `reusable` argument of `refill()` (the controller's `reusable()`: an idle parked agent that fits) make the extra start 0, so a reused agent never trips the spawn cap.
- `reusable()` takes a `used` set per refill, so one parked agent is promised to one item only, and the fallback of `begin()` (the message failed) checks `capHit()` again.
- `sweep()` logs `pipeline_agent_released` for parked agents that are gone or stopped (`agentInfo` is `undefined`) and stops nothing (`release(..., stop = false)`: the agents already ended, and stopping from `setStatus` would re-enter `stopAgent`).
- `release()` skips an agent that is no longer parked, so no event repeats; `agents.ts` calls it from `setStatus` (stopped, error) and `deleteAgent`, and the controller before each refill and move.
- Costs: a move books `unbooked()` = `costOf(agent)` minus what earlier events charged to it, also in `liveCost()`.
- `pipeline_agent_released {agent, reason: rotated|item|reload|ended, costUsd?}` removes an agent from the pool and the controller stops it: at the end of an item with its own worktree (before `finish` removes it), when the pipeline ends or is stopped (a pause keeps the pool), when a reload changes or removes the step's reuse, agent or workdir, and when a parked agent is gone or refuses the message.
- `managed()` tells `agents.ts` to skip the generic context and budget alerts for an agent that is parked or works a later item (not its first).
- `parked()` makes the `send_to_agent` tool refuse the agent, and the arbiter prompt says never to send to one.

**Step system prompt.**

- `steps.<step>.system_prompt` is static: `parse()` refuses a `{{name}}` in it, and `task()` returns it as `StepSpawn.stepPrompt`, as written, never rendered.
- `spawnAgent(..., { stepPrompt })` stores it as `Agent.stepPrompt` (the `spawned` event restores it) and `agentOptions()` appends it to the system prompt after `\n\n`.
- `fits()` requires `i.stepPrompt === step.system_prompt` (undefined counts as empty), `agentInfo` returns `stepPrompt`, and the reload release key includes `system_prompt`.
- Messages to a parked agent carry the rendered `prompt` only.
- `pipeline-check` warns about `reuse` with `workdir: item` and on a step named like a review.
- Tests: `test/pipeline/pipeline.test.ts` and `test/pipeline/pipeline-wiring.test.ts` (names start with `reuse:` and `system_prompt:`), `e2e/pipeline/pipeline.spec.ts`, `e2e/pipeline/pipeline-system-prompt.spec.ts`.

**Collect step** (`src/pipeline/pipeline-git.ts`). `pipeline_start` creates `hatari/<pid>-fixes` from the spec's `base` (an existing one is kept; a missing `base` refuses the start). When an item's move would reach `done`, `collect()` cherry-picks its commits that the integration branch lacks (`--cherry-pick`, so an item collected before adds nothing) in a throwaway worktree on a detached HEAD, then moves the branch with `update-ref` and the old value. Any failure (a conflict, a merge commit on the item branch, the integration branch checked out somewhere, a branch that moved meanwhile) runs `cherry-pick --abort` and leaves the integration branch, the item branch, the item worktree and the repo checkout as they were; the move then becomes an escalation (`holdDone` in `advance()`) with the git message. The pipeline never runs `git merge`, never makes a merge commit, never pushes, never touches `base` and never deletes a branch; hooks of the repo do not run in its git calls. Commits reachable from the spec's `base` are never collected (an item rebased onto a moved base brings only its own), every git call has a timeout (`limits.gitTimeoutMs` of `pipelines.json`, default 120 s) and runs with signing off, a missing git identity gets its own message, and the result carries a `note` (uncommitted files left in the worktree, branch gone, nothing new) that `pipeline_advance` repeats. A start that adopts an existing `hatari/<pid>-fixes` with commits not in `base` warns.

**Automatic cleanup** (`cleanupWorktree(a)`, run by `tidy()` when an agent is stopped and by `cleanup()` for every agent of a workspace right after `detach()` in `archiveWorkspace`, which returns `{ kept }` for a toast): removes the worktree and its `jarvis/...` branch (`branchOf`) only when nothing is lost. The branch must be on `main` (or `master`): an ancestor (an agent that changed nothing is one), or all commits show as `-` in `git cherry main <branch>` (rebase-merge). The worktree must have no uncommitted or ignored files, except an untracked top-level seeded folder (`SEED_DIRS`, `node_modules` today; a symlink is unlinked, never followed; a real dir is deleted; a tracked one is left to git). It runs `git worktree remove` without `--force`, then `git branch -d`, and `-D` only when `-d` refuses after those proofs. Anything else stays and is logged (`cleanup <id>: ...`). Only the agent's own branch (`branchOf`: `jarvis/<worktree folder name>`) is touched; nothing is pushed. An agent with parked ignored files keeps its branch, since a restore needs it. A stopped agent whose worktree was freed gets a new one from `main` on its next message (`needWorkdir`, in-memory `cleaned` set; after a restart it has no workdir). A restored workspace gets no workdir for an agent whose branch was cleaned.

**Delete agent** (`deleteAgent`): refused if it has children. If the worktree has uncommitted changes, it throws `DirtyWorktree` (HTTP 409) and the UI asks: `commit` (to `jarvis/<id>`) or `discard`. The branch is kept by the delete itself. `git worktree remove` deletes the files git ignores without asking, and a commit leaves them out, so they get the same 409: `wtIgnored(a)` (`git status --porcelain -z --untracked-files=normal --ignored=matching`, an ignored dir is one entry) lists them, and a second section lists the agent's files still in `parked-ignored/` (it has no workdir, or a restore could not put them back); both are deleted with the agent. An agent's own plain workdir (no repo) that is not empty gets a 409 too, and `commit` is refused. Each list shows 10 entries, then `…`. The 409 has a header `x-can-commit: true|false`, true only with uncommitted changes; without them the UI offers only DISCARD (`FILES IGNORED BY GIT` or `FILES OUTSIDE GIT`). A `commit` sent without changes commits nothing. `--force` is used only to discard changes, so a populated submodule still makes the remove refuse.

**Archive workspace** (`archiveWorkspace`): designed to lose nothing.

1. Refused while any agent is `running` or `waiting`.
2. Dirty worktrees: refused unless `commit: true`, then each is committed to its own branch.
3. Clean worktrees are removed (branches stay). Just before, `park()` moves the files git ignores into `parked-ignored/<agent-id>/` by rename, writing their list to `parked-ignored/<agent-id>.json` first (temp file and rename), so a crash midway loses nothing. A rename across devices (`EXDEV`, `worktrees/` and `workspaces/` on different filesystems) fails, and the archive aborts as in step 4 with every file back in place. A path that is already parked aborts it too, since a rename would replace it. Plain workdirs move into `parked-workdirs/`.
4. If git fails midway, `reattach()` puts back what was removed and the workspace stays active. It also unparks the ignored files of a worktree that is still there (its remove failed after `park()`). After a crash in this step, `createWorkspace()` does the same when the workspace loads: files listed for a workdir that exists go back into it. `reattach()` tries every agent before it throws, and if a workdir cannot be put back the error names it; the branches still hold the work.
5. The folder moves to `archive/<id>/` with `meta.json`. Last, the notes folder `workspaces/<id>/` moves to `workspaces/_archive/<id>/` (see Notes); a failure there only warns.

The workspace `memory/` and `memory-tasks/` folders live inside the workspace data folder, so archive and restore move them with it; the global and project memory tiers stay where they are (see Agent memory).

**Archive is async.** `archiveWorkspace()` awaits git (`gitA`, promisified `execFile`) and `fs/promises` renames, so the server keeps answering (polling, SSE) while it runs; the sync `git()` and `reattach()` stay for other callers (the failure rollback of step 4 stays sync). One archive per workspace at a time: a second request gets 409 `archive in progress: <id>`. Start and end are logged with the elapsed ms (`archive <id>: done in N ms`). The UI shows `Archiving <name>…`, disables the menu item (with the visible hint line "an archive of this workspace is running" and the same text as its title) and always refreshes the tabs afterwards. Left sync on the path, as short local file work: `syncJournals`, `writeIndex`, `saveRegistry`, `countOpenItems`, `meta.json` write. Async commits of notes queue behind each other (`commitNotesAsync`).

**Restore** moves it back and re-creates worktrees from their branches, then `unpark()` moves their ignored files back. A file stays parked, with a warning, if the checkout now has its path (or a file where a parent dir was), or if it would land outside the workdir: an absolute path or `..` in the list, or a parent dir the branch made a symlink to elsewhere (`reattach()`; a stale registration of the agent's own worktree path, left by a folder deleted by hand, is removed first with `git worktree remove <path>`; other worktrees of the repo are never pruned, since one on an unplugged drive would lose its admin dir). An agent whose branch is gone (merged and deleted) or whose repo is gone stays in the graph without a workdir, with a warning in the server log: messages and `/compact` to it are refused with "has no workdir", a child's report goes to the nearest ancestor that has a workdir (the arbiter always has one), and it can be deleted. Any other error (the branch checked out elsewhere, a locked stale worktree, a permission error under `worktrees/`) fails the restore: `reattach(true)` takes back only the workdirs this attempt checked out (`park()` moves everything git ignores in that fresh checkout, which is what `unpark()` put back plus anything a checkout hook made, then the worktree is removed without `--force`; plain dirs move back into `parked-workdirs/`), workdirs that were already there before the restore are left alone (files parked under one went back into it when the workspace loaded, and stay there), and the folder moves back into the archive with its `meta.json`, so it can be retried after the fix. An agent without a workdir, or with files that could not go back, keeps its `parked-ignored/` entry in the active workspace until it is deleted. **Permanent delete** works only on archived workspaces, needs the exact workspace name, lists the parked workdirs and parked ignored files it deletes, and never touches branches in your repos.

## HTTP API

The server binds to `127.0.0.1` only (`PORT`, default 7777). Every arbiter endpoint lives under `/api`; so do the runner, metric-collector and pipeline routes. Assets (`/`, `/js/*`, `/css/*`) keep their paths.

Route details:

| Method and path | Body | Returns |
|----------------|------|---------|
| `GET /api/workspaces` | | `{workspaces: [{id, name, project?, notes?, runnerSources?, squadId, squadLabel, arbiterModel, running, waiting, costUsd, ceiling, arbiterLive, intercom, reports, reportFiles, panels: [{panelId, badge?}]}], archived, settingsModel, voice, voiceAutosend, voiceMaxS?}`; `squadId` is the resolved squad (own id, else the file default, else the first squad), `ceiling` the squad's `costCeilingUsd`, `reports` the size of the workspace's reading queue (report files sent with `send_report` and not opened yet, the tab's amber dot), `reportFiles` the queue (`{file, mtime, path, title?}`, the docs dialog's unread group); a sent path that no longer exists (deleted or renamed) leaves both the count and the list, the queue entry stays, so a file recreated at the same path reappears |
| `POST /api/workspaces` | `{name, project?, notes?, squadId?}` a missing `squadId` = the file default | new workspace meta; a missing `notes` folder is created |
| `POST /api/workspaces/rename` | `{ws, name}` | 204 |
| `POST /api/workspaces/reorder` | `{ids}` tab order; unknown ids ignored, unlisted ones go last; persisted in `workspaces.json` | 204 |
| `POST /api/workspaces/notes` | `{ws, notes?}` sets the notes folder (created if missing); empty clears it. See [NOTES.md](NOTES.md#server-endpoints) | 204 |
| `POST /api/workspaces/squad` | `{ws, squadId?}` a missing `squadId` = the file default | 204; ends all sessions of the workspace (see Connections and squads), logs the `squad` event |
| `POST /api/workspaces/archive` | `{ws, commit?}` | `{kept, notes: {result, open, parked, error?}}`, 409 if dirty or if an archive of it is already running; `POST /api/workspaces/archive/preview {ws}` gives `{open, parked}` |
| `POST /api/workspaces/restore` | `{id}` | meta |
| `POST /api/workspaces/archived/info` | `{id}` | `{name, agents, parked, ignored, branches, ...}` |
| `POST /api/workspaces/archived/delete` | `{id, name}` | 204 |
| `GET /api/squads` | | the whole squads store (no secrets in it; the squad dialog reads it as-is) |
| `POST /api/squads/create` | a squad body, optionally with `mcpServers` (the Tools tab catalog; written onto the store, a body without the key leaves it alone) | the new squad |
| `POST /api/squads/update` | `{id, ...squad body}` (the whole body; an optional field left out is cleared, except the store-level `mcpServers`) | the squad |
| `POST /api/squads/delete` | `{id}` | 204; 400 while a live workspace names it (the message lists the workspace names) or for the last squad |
| `POST /api/squads/default` | `{id}` | 204 |
| `GET /api/connections` | | `{connections: [{id, name, baseUrl, harness, models, effortMap?, hasKey, keyTail?}], login?}`; the key is never returned; `login` is the built-in login's settings record (effortMap, per-model context limits), never a connection |
| `POST /api/connections/create` | `{name, baseUrl, apiKey, harness, models, effortMap?}` `apiKey` required | the new connection |
| `POST /api/connections/update` | `{id, ...same}` an empty or missing `apiKey` keeps the stored key | the connection; a changed resolved key restarts the sessions of workspaces using it |
| `POST /api/connections/login/update` | `{effortMap?, models?}` the login settings record (key `''`) | the record (its own route, never the connection CRUD); 204 when an all-empty save removes it |
| `POST /api/connections/delete` | `{id}` | 204; 400 while a squad role or logist names it, or a live workspace |
| `POST /api/connections/test` | a connection body (a stored `{id}` reuses the stored key and models) | `{ok, results: [{model, ok, status?, answered?, cacheCreationTokens?, cacheReadTokens?, error?}]}`: one 1-token `POST <baseUrl>/v1/messages` per model entry, in parallel, 15 s timeout each, key redacted from the errors; `ok` = all passed |
| `POST /api/connections/probe` | `{ws}` = the status probe; any other body = `testConnection` | `{ok, answer?, error?}` for the probe; the outcome lands like a real run and colors the dot |
| `GET /api/pins?ws=<id>` | | `{pins: [{id, label, text, side}], max}`; own page only |
| `POST /api/pins/add`, `/update`, `/delete`, `/reorder` | same shape with `ws` | as the getters and setters of `src/agents/pins.ts`; a body over 1,000,000 characters is a 413 |
| `GET /api/panels?ws=<id>` | | the workspace's panels; 404 for an unknown workspace |
| `POST /api/panels/action` | `{ws, panelId, action, ...args}` | the handler's result; a pipeline panel id answers 404 (the pipeline controls live under `/api/pipelines`) |
| `GET /api/local-file?path=` | | read-only file for chat links; the same path policy as the other local-file routes; a served file that sits in a workspace's report queue (`send_report`) leaves it (`report_seen`) |
| `POST /api/local-file/resolve` | `{ws, paths}` | maps relative chat paths to absolute ones |
| `POST /api/local-file/open` | `{path}` | opens the file in the system default program; the same policy and the same Origin rule; a queued report opened here leaves the queue too |
| `GET /api/recent[?project=path]` | | folders used before; see [NOTES.md](NOTES.md#setting-it-up) |
| `GET /api/health` | | SSE, per-connection outcome map (the dot of the open workspace's key); sent on change; not in any event log |
| `GET /api/agent-log?ws=<id>&id=<agent>` | | `{pos, events}`: the log events of one agent |
| `GET /api/events?ws=<id>` | | SSE: slim snapshot, `ready`, live events; a `: ping` comment every 30 s |
| `POST /api/voice/start`, `/api/voice/stop`, `/api/voice/cancel`, `/api/voice/level` | | voice input, only when voice is on (404 otherwise); [VOICE.md](VOICE.md#server-endpoints) |
| `POST /api/say` | `{ws, text}` | message to the arbiter |
| `POST /api/intent/create` | `{text}` | for the Telegram bridge: one cheap askQuick turn without tools reads a create-workspace request from free text |
| `POST /api/send` | `{ws, id, text}` | message to any agent (also a logist id: auto-spawn or reuse) |
| `POST /api/answer` | `{ws, reqId, allow, answers?, annotations?}` | answer a permission prompt |
| `POST /api/stop` | `{ws, id}` | |
| `POST /api/compact` | `{ws, id}` | sends `/compact` into the idle session |
| `POST /api/reset` | `{ws}` | manual arbiter reset |
| `POST /api/stopall` | `{ws}` | |
| `POST /api/config` | `{ws, id, model?, effort?}` | live model or effort change |
| `POST /api/delete` | `{ws, id, dirty?: 'commit' \| 'discard'}` | 409 if dirty and no choice, with `x-can-commit` |
| `POST /api/board` | `{ws, to?, text}` | note from `user` |
| `GET /api/memory-promotes` | | `{proposals: [{name, hash, summary?, from, ws, stagedAt}]}` the pending global memory promotes of all workspaces, while each staged copy exists (see Agent memory) |
| `GET /api/memory-promotes/files?name=&hash=` | | the staged file text for the Questions dialog's promote pane, capped at 400 lines / 64 KB like the runner source files; 400 bad name or hash, 409 stale |
| `POST /api/memory-promotes/approve` | `{name, hash}` | installs the staged copy into the global tier (the full validation re-runs on it; a refusal drops the staging and tells the holding workspaces; a transient failure of the write itself keeps the staging, a retry works); 409 stale |
| `POST /api/memory-promotes/reject` | `{name, hash, reason?}` | drops the staged copy; the promoter's source file stays; 409 stale |
| `POST /api/restart` | | `{restarting: true}` at once; the soft restart runs on its own (see Persistence and restart). Every other command answers 503 while it runs; reads keep serving until the old process exits |

The pipeline (`/api/pipelines...`), runner source (`/api/runner-sources...`), metric collector (`/api/metric-collectors...`) and runner (`/api/runners...`) routes keep their bodies and answers; their tables are in [PIPELINES.md](PIPELINES.md#http-endpoints), [RUNNERS.md](RUNNERS.md) and [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md).

Same Origin and loopback rules: every request must have a `Host` of `127.0.0.1:<port>` or `localhost:<port>`, otherwise 403 (this blocks DNS rebinding). Every non-GET `/api` request must also have `Content-Type: application/json` and an `Origin` of the page itself, otherwise 403. GETs that read local data keep the `ownPage` check; `/api/events` and `/api/health` keep their SSE shape and ping. Errors are 400 with the message as plain text. Each one is also logged to stderr (`server.log`) as method, path and JSON-quoted message, never the request body. Example:

```bash
curl -X POST http://127.0.0.1:7777/api/say \
  -H 'content-type: application/json' -H 'origin: http://127.0.0.1:7777' \
  -d '{"ws":"main-ab12","text":"Add a health check endpoint"}'
```

## Web UI

The UI is `public/index.html` (markup only), `public/css/` and `public/js/`. Code references to `public/index.html` elsewhere in this document mean the `public/js/` modules (and `public/css/` for styles): find a name with `grep -rn name public/js`.

- `css/`: `tokens.css`, `base.css`, then one file per component (`graph`, `panel`, `composer`, `dialog`, `dlgkit`, `status`, `tabs`, `workspace-dialogs`, `archived`, `menu`, `empty`, `blocks`, `columns`, `jobs`, `pipeline`, `pipelines-dialog`, `runners`, `connections`, `pins`, `mdview`).
  - `tokens.css`: `:root` variables: palette, translucent cyan `--cyan-aNN`, shared `--rule` and `--focus` borders and outlines, transition times, fonts, panel geometry.
  - A color or time used twice goes here, not as a literal in a component file.
  - `index.html` links each file in cascade order; there is no `@import` and no `@layer`.
- `js/`:
  - `main.js` (entry: loads every module), `testhooks.js` (the `window` globals of the e2e specs), `state.js` (shared maps and flags, the open workspace `WS`, the event stream, panel data; a `let` that other modules assign has a `setX` setter, imports are read-only), `ui.js` (late-bound actions, see below), `api.js` (POST helpers, `busyClick` the honest-pending button guard: disabled + aria-busy + the label swapped for the lone spinning glyph while the handler runs, a second click a silent no-op, prior label and disabled state restored in `finally`, the health stream), `stream.js` (the per-workspace event stream).
  - `util/` holds `dom.js`, `toast.js`, `time.js` and `choose.js`.
  - `time.js`: `fmtMoment`/`fmtTs` "21:25" today, "1 Dec 21:25" on older days; `fmtFull` for titles; `fmtStamp` "18-12-2026 14:02" (the Approved rows); `fmtAge` "2 min".
  - `fmtRunning` "running 44m", one tier for every running row of a list (the list's longest running span picks the unit, so rows never mix formats; a single-digit value pads with a zero when the longest span reaches the tens).
  - `dlgkit.js` (the dialog frame kit, see below), `codeview.js` (the shared file viewer, see below), `drafts.js`, `viewport.js` (view box, saved positions), `mapinput.js` (drag, pan, zoom), `graph.js`, `fold.js` (fold state), `foldops.js` (fold actions), `nodes.js`, `title.js` (chat header).
  - `log.js` (the agent log lines; a tool call text is shown in full, uncut), `markdown.js`, `mdview.js` (the tabbed docs dialog and its corner pill, see below), `select.js`, `ask.js` (the Questions dialog and its dock pill, see below), `events.js` (the `handlers` table), `tabs.js` (tab strip, settings menu, start-up refresh), `wsops.js`, `menu.js` (the right-click menu: anchored below an element or at the pointer, separators, disabled items as `aria-disabled` so the hint tooltip still shows), `archived.js`, `newws.js`, `sidebar.js`, `pins.js` (the pins orbit and its dialog, see below), `voice.js`, `panelgeom.js`, `views.js`.
  - `wssetup.js` (the Workspace setup dialog: the tabs (Runners, Metric collectors, Panel metrics; no Cost ceiling tab, the ceiling lives on the squad), each with its own Cancel and Save through `guardTabs`, a warn dot on every dirty tab label, one close ask listing the dirty tabs).
  - It reuses `runnersView`/`collectorsView`, the Metrics tab edits the whole `metrics-ui.json` layout and saves it with its Save tab, `syncWsSetup(list)` on every refreshTabs keeps the dialog bound to its workspace and closes it when the workspace disappears.
  - `runners.js` (the Runners dialog: master-detail in the global and the workspace scope; `runnersView(host, {ws})` builds it and is reused by the Workspace setup dialog).
  - The detail tabs are Settings, Jobs (workspace scope only, the one place with Cancel job and its inline confirmation) and Logs (the run history of `GET /api/runner-sources/runs`).
  - A click on a run replaces the tab content with the log view: Back to runs, search with highlights and a match count, Follow tail polling the new bytes every 2 s while the run is live, Copy and the download link. Follow is on at open for a live run and rides the scroll: scrolling up turns it off, reaching the bottom again (within 30 px) turns it back on; the Workspace setup dialog closing ends the log view like the Runners dialog closing does. `runnerPanelSoon()` refreshes the Jobs rows on each `panel` event while the dialog is open.
  - `metric-collectors.js` (the Metric collectors settings dialog), `pipelines-dialog.js` (the Pipelines dialog and the escalation dialog), `connections.js`.
  - `panels/`: `kinds.js` registry, one file per kind: `jobs.js`, `pipeline.js`, `checklist.js`, `metrics.js`; `jobrows.js`, `body.js`, `columns.js` shared.
  - `metrics-model.js` pure helpers, `metrics-ui.js` the per-workspace `metrics-ui.json` layout (GET, debounced PATCH, `flushMetricsUi` before the Panel metrics tab reads the file, `applyMetricsUi` after its Save), `metrics-drag.js` reordering, the head gear's settings popover in `metrics.js`.
- Layering: the import graph has no cycles (`test/ui/import-cycles.test.ts` fails on one).
  - Layers, low to high: `util/` and `ui.js`; `state.js`; `api.js`; shared helpers and state-bound views (`drafts`, `viewport`, `fold`, `markdown`, `log`, `title`, `views`, `graph`); features (`select`, `nodes`, `sidebar`, `wsops`, dialogs, `mdview`, `panels/`); the top (`events`, `stream`, `tabs`, `main`).
  - A module imports only lower layers, and `util/`, `state.js` and `api.js` never import a panel or any feature.
  - When a low module must call a higher one (`ui.select`, `ui.refreshTabs`, `ui.switchTo`, `ui.askDirty`, `ui.schedulePanels`), the higher module registers the function in `ui.js` at load time and the low one calls `ui.name()`.
  - Start-up work lives in the module it belongs to (`connections.js` loads the connections, `tabs.js` starts the tab refresh).
- Dialog frame kit (`dlgkit.js`, `css/dlgkit.css`): every `<dialog class="dlg">` shares one frame: a `.dlg-head` (62 px, a sentence-case `h3.dlg-title` at 22 px, an optional `small.dlg-sub`, exactly one close cross `.dlg-x`), a `.dlg-body` scroll region, an optional `.dlg-foot`, and `container: dlg` widths (`.dlg.wide` clamps to the viewport, small dialogs sit at `min(560px, 94vw)`). The Questions dialog is the one exception: its Q15 FIT card overrides the shared head and bounds with its own compact 46 px strip and content-sized 600 px body (see `ask.js` below).
  - `openDlg(dlg, {opener})` remembers the opener (its `data-fk` and the `data-panel` of its section) and returns the focus to it when the dialog closes. `openDlg(dlg, {nonModal: true})` shows the dialog with `show()` instead of `showModal`: no backdrop, no focus steal, and an outside click does not close it; a document keydown gives the non-modal dialogs their Escape (skipped while a modal dialog is stacked above). That keydown runs one order: a modal dialog owns the key first, then the top-most open non-modal closes (stopped), and only with no dialog open do the registered idle hooks (`onIdleEscape(fn)`, returns its unregister function; the docs dialog is the one user) get the offer: the first hook that returns true takes the key, an unhandled Escape falls through to the page's own fallbacks (the chat panel close) untouched.
  - `guardDlg(dlg, model)` (one form: Cancel and Save) and `guardTabs(dlg, tabs)` (per-tab saving, "Save") render the footer, the "N unsaved changes" counter, "Next change" and the dirty close bar (a close attempt on a dirty dialog shows "Unsaved changes." with Discard and Keep editing instead of closing).
  - `toast.js` routes `.dlg-x` through `ui.closeDlg`, which consults the guard.
  - The kit also holds the shared builders: `chip(state)` (one chip map: ok, warn, crit, n), `mdRow`/`sortSublists` (master-detail list rows with the lower sublist "Not running here" / "Disabled everywhere"), `switchRow`, `warnBar`, `tabsRow`, `emptyState`.
  - The Connections Settings section pattern `sec`/`rowOf`/`valOf` (the section title with its muted caption in a left column, the label-left field-right rows with thin dividers, the read-only value row; shared by Connections, Squads and the Runners and Metric collectors Settings tabs, its styles live un-scoped in `dlgkit.css`).
  - `secsField` (the seconds field of the Runners and Metric collectors settings forms: the uniform 84 px box with the muted unit "s" inside at its left and the right-aligned mono value, one-click preset chips right of it).
  - The plain-word rule in red in the row's second grid line only while the value is invalid, which keeps Save off through the model's `valid()`; `emptyOk` lets an empty field mean "no override"; the blocked Save renders in a clearly disabled style.
  - `codeview.js` (`codeView(files, {warn, dim, wrap, ...})`) renders the file texts of `/api/runner-sources/files` and `/api/metric-collectors/files`: one tab per file, line numbers in their own column, `textContent` only, "Showing 400 of 450 lines. The last 50 lines of this file are not shown." for a truncated file (a payload without `totalLines` keeps "Shown up to 400 lines").
  - `wrap` adds the Wrap toggle (on by default, long lines fold instead of scrolling sideways) and `seen` the green viewed dots of the opened files.
- Pins orbit (`pins.js`, `css/pins.css`, `<dialog id="pinDlg">`): an SVG group `#orbit` inside `#world` (before `#core`), so it pans and zooms with the map.
  - It always surrounds Jarvis (the arbiter circle at the world origin), whatever agent is selected or whether the chat panel is open; pins exist only on the arbiter and belong to the open workspace's project (`GET /pins?ws=` returns `{pins, max}`, every write sends `ws`; a change of `WS` clears the tags and reloads).
  - A tag click posts `/send {id: ARBITER, text}` and never touches `#dinput` or the selection.
  - Placement is fixed: it depends only on the saved order and the `side` of each pin, never on agents, the zoom, the panel, the window or other circles.
  - The pins of a side are rows of 30 units, centered on the circle, on an arc of radius `R0` (150, flattened near the poles).
  - Label widths are measured in a hidden HTML span (SVG text length changes with the zoom).
  - Zoom: the orbit is in world units like the nodes, with no scale of its own, so arc, rows and tags zoom with the view and the gap to the circle stays proportional to it at any agent count (tag text gets smaller on zoom-out, like the node labels).
  - `render()` is idempotent: it skips when a signature (pins with sides, flash and busy state) is unchanged; the pan is not in it.
  - Redraws come from MutationObservers on `#nodes` (child list only), `#core`, `body` and the `#panel` class (opening the panel also reloads `GET /pins`), and a ResizeObserver on `#view`.
  - Each side is a `g.col` that holds a transparent `rect.zone-bg` over its column, the tags (`g.sat`) and, on the side of the last pin in the saved order, the `+ PIN` tag one row below the column (`g.sat.add`, not in the layout; absent at the 12-pin limit, which the server also enforces with a 400).
  - The hover zone is the `g.col`: tags are dimmed at rest (`opacity: .4`, dots and lead lines `.6` more, about 2.7:1 for the label, below WCAG AA on purpose) and light up on `.col:hover` or `.col:has(:focus-visible)` (keyboard focus only: the focus a mouse click leaves on a tag, or gives back to a rebuilt tag after a mouse add or edit, does not keep the side lit) or while its right-click menu is open, the tag under the pointer a bit more.
  - While the menu is open, class `ctx-open` sits on the `g.col` of the menu's pin, kept through a rebuild and removed by the close callback of `menu(ev, items, onClose)`, which runs once when the menu closes by any route or another menu replaces it; so the side stays lit with the pointer on the menu.
  - `+ PIN` is `opacity: 0` and not clickable until then, so nothing moves when it appears.
  - With no pins a faint dotted arc (`.orb-arc.hint`) marks the zone on the right.
  - Drag: a `pointerdown` on a tag (button 0) captures the pointer and holds redraws back (`dragging`); after 6 px the tag follows the pointer and a dashed line marks the row.
  - On release inside the map the nearest row of the side under the pointer is taken from the pins as they are then, `POST /pins/reorder {ids, sides}` saves order and sides, and the click that follows is swallowed (by a capture listener on `document`, also when the button is let go after an Escape; the next press disarms it, and a click with `detail` 0, from the keyboard or a script, passes).
  - Escape, `pointercancel`, a lost capture or a release outside the map cancel; a drop is ignored when the pin is gone or the workspace changed.
  - The menu has Move up and down (within the side) and Move to the other side.
  - A new pin gets the side `+ PIN` was shown on (`side` in `/pins/add`).
  - Auto-fit (`graph.js fit()`) includes the orbit bounds (`orbit.box` in `viewport.js`, in world units, reported by `render()`); the union is widened symmetrically around the core (the world origin), so a one-sided or empty orbit keeps the moon horizontally centered; a drop or a side move does not refit the view.
  - Tags stop `pointerdown` and `dblclick` so the map neither pans, drags nor resets and no circle is selected; the right-click menu is the shared `menu()`.
  - Pins can lie under an approval card or other circles (they do not avoid them); a tag shows at most 24 characters of its label (the tooltip has the whole text).
  - Limits: no long-press menu on iOS.
- `testhooks.js` puts a few names on `window` (`handlers`, `agents`, `selected`, `WS`, `select`, `setPanel`, ...) for the e2e specs, which read and drive the app with `page.evaluate`. The app does not use them; add a name there when a spec needs it.

Main parts of the script, in order:

- Graph state: the `agents` map (`id -> {agent, g, link, act, live}`), `layout()`, `fit()`, `place()`, positions in `localStorage` (`jarvis.positions.<ws>`).
  - `layout()` does nothing while `replaying` (the snapshot after a connect or workspace switch); `ready` lays out once.
  - `select` builds only the last 300 log lines (`LOG_TAIL`, the rest after a click on "earlier lines"), and the log of an agent other than Jarvis is loaded by `loadLog` on first select.
  - Nodes created during the replay start folded, so the tree shows only its final state.
- `addAgent`, `removeAgent`, `setStatus`, `pulse` (animation along a link), `log`, `renderTitle`, `select` (side panel), `showAsk` and `showQuestions` (the Questions dialog, `ask.js`).
  - The Questions dialog (`<dialog id="askDlg" class="dlg wide">`, "Questions"): a 46 px left rail (`#askRail`, a vertical tablist) of numbered bookmark tabs, one pane visible at a time (`#askPanes`, `role=tabpanel`, the rest hidden). One tab per permission prompt (`reqId`), one per question of an `AskUserQuestion` (one `/api/answer` POST answers every question of the reqId at once), one per pending global memory promote.
  - The dialog is a content-sized card (Q15 FIT): the width caps at 600 px, the height wraps the visible pane (capped at 76 vh) and the card hangs from the raised pill's slot (bottom 98, the pill top plus a gap) instead of the shared tall centered frame; the head is the compact 46 px strip (14 px title, 12 px sub) while every other dialog keeps the 62 px head. The type scale is 13.5 px body / 12 px secondary; the permission pane's command JSON sits in a framed 11 px mono block; the option rows are full-width buttons of one shared width (no stepped edges), the Other and Notes inputs stack on separate 28 px rows under them.
  - The panes keep the old controls: the ALLOW/DENY pair, option rows (picked `.on`, description, an inline option image when the option carries `image`: http(s) src direct, a local path via `/api/local-file`), Other and Notes inputs, the ANSWER/SKIP pair (ANSWER stays off until every question of the reqId has an answer); the promote pane shows the staged text, a Reason input and the Approve/Reject pair (Approve off until the staged text is on screen). Every decision pair is a `.btn-pair` row at the bottom of its pane, right-aligned with content-sized buttons: the negative button (DENY, SKIP, Reject) left, the confirm (ALLOW, ANSWER, Approve, pri fill) rightmost.
  - A submit spins the clicked button (`busyClick` of `api.js`: the one `↻` glyph in its frozen label-width seat) and locks every other control of that reqId (`disabled` plus `aria-busy`) until its POST resolves; only a failure unlocks, so a retry stays possible. The promote pane's Approve/Reject, the runner-source and metric-collector decisions all wear the same `busyClick` pending; the promote and runner card pairs lock together for the flight.
  - Arrival: the first live ask-type event after `ready` (a permission, a question or a live `memory_promote_proposed`) opens the dialog non-modal above the pill (see dlgkit above); every later arrival docks. Items replayed by a snapshot (page load, reload, reconnect, workspace switch) dock quietly and never auto-open; the epoch re-arms on a reconnect or workspace switch.
  - The dock pill (`#askPill`) sits in the corner pill row (`#pillRow`, fixed bottom-left at left 16 bottom 60 so the corner stacks status, hint, pill without overlap, 10 px of air above the hint's top): "Questions" plus the waiting count, hidden at zero, an amber dot while any tab was never opened, an amber frame and dot while a promote waits; a click opens or focuses the dialog on the first unopened tab. The docs pill (`#docsPill`, mdview.js) joins the same row to the right, with the same amber dot while the open workspace holds sent report files the user has not read yet (its title and aria-label say the count in the tab dot's wording, and with no open file the count hides and the dot alone keeps the pill up). While the ask pill shows, `#asks` gets `askpill` and its cards stack higher (bottom 106). The status strip and the hint never move for the pill. The runner-source and metric-collector approval cards stay cards in `#asks`.
  - The head carries a dock-to-pill button (`#askDock`, the mdview fold pattern, a chevron pointing down for the fold down to the pill) beside the close cross: the click runs the same close as Escape and the cross, the questions stay docked and the pill keeps their count.
  - `answered` removes a reqId's panes, `memory_promote_decided` the promote pane; the last removal closes the dialog and hides the pill. The page state (the seen tabs, the active one, open or docked) is per workspace: a sentinel in `#asks` plus a MutationObserver fires on every connect (`stream.js` wipes `#asks`), the workspace id tells a switch from a reconnect, a switch swaps the page state to the target workspace's own while its items re-arrive via the replay, and a reconnect on the same workspace keeps everything (seen questions stay seen). `askInfo()` in `testhooks.js` exposes `{count, open, active, unopened, arrived, replaying}` for specs.
- `renderMd`: the Markdown subset shown in the log (``` fences (a `div.codeblock` with the `pre` and a Copy button that writes the block text to the clipboard), pipe tables, ATX headings (`h1`-`h6`), top-level unordered and ordered lists (deeper indentation stays plain text), `![alt](src)` images (http(s) src direct, a local absolute or chat-relative path via `/api/local-file`, lazy), `code`, `**bold**`, `[label](url)` and bare URLs, http(s) only, opened in a new tab with `noopener`). A local file path is a link to `/api/local-file` (the server decides what is allowed); a plain left click on a `.md` path opens the docs dialog (below) instead of the system editor round-trip (`POST /api/local-file/open`) that every other file uses; the href stays for middle/ctrl-click.
  - It builds DOM nodes with `textContent` and never uses `innerHTML`: agent text is untrusted, and the page can answer permission requests.
  - Tool and meta lines stay plain text.
  - An agent id the workspace knows (the `⇒ id:` routing lines, the `[agent id finished]` notices, report bodies) is an `a.agent-link` that opens that agent's chat, the same `select` as a node click.
  - It is focusable and Enter or Space activates it, an id inside a `code` span stays verbatim text, and a look-alike word or an id of another workspace stays text (`agentLinks` in `public/js/markdown.js`, rebuilt when the id list changed).
- Docs dialog (`mdview.js`, `css/mdview.css`, `<dialog id="mdview" class="dlg wide">`): `openMdViewer(abs, refetch?)`, registered on `ui` and called by a plain click on a served `.md` link, keeps a per-workspace registry (a `Map` of workspace id to that workspace's own files `Map`, page-session state) of the open files keyed by absolute path; one entry holds its rail tab, its pane, its saved scroll and a per-entry `seq` so only the last fetch of an entry renders. A file already in the registry is just reselected, never refetched (an unread-row click passes `refetch`: the serve is what marks the file seen again, so even an already-open file fetches and re-renders); a new one is fetched (GET `/api/local-file?path=`, the only serving route) and rendered with `renderMd` and the file directory as its base: a relative image src resolves against that directory (`/api/local-file?path=<dir>/<src>`), not the chat-relative workspace bases of `resolveRel`. A failed or denied fetch shows one `.md-miss` failure line inside its own pane. A non-`.md` report kind opened from the unread group (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.pdf`) gets a plain image pane instead: one `<img>` whose src is the same `/api/local-file?path=` URL (the img's own GET is the view and the serve), no markdown rendering, the `.md-miss` line if it answers 404.
  - The frame is the Questions dialog pattern (`ask.js`): the compact head (the title "Docs", the `#mdSub` "N open" count, the `#mdCollapse` chevron dock-to-pill seat immediately left of the close cross, its glyph pointing down), the body a row of `#mdRail` (a 46 px vertical tablist, composer.css shares the ask rail rules) and `#mdPanes`. The rail holds one numbered `.ask-tab` per file in arrival order (the number only; the file basename goes in the tab's `title` and `aria-label`), the active tab outdented with the amber accent, plus a hover-revealed per-file close cross (`span.md-x`) that removes that file; removing the active file selects a remaining one, removing the last closes the dialog and hides the pill. Under the open-file tabs the rail holds the unread group (`.md-unread`, a `role=group` "Unread report files" inside the rail's tablist: the rows are not tabs): the open workspace's sent-and-not-yet-opened report files (the tab dot's own set, from the `workspaces-poll` event that `refreshTabs` broadcasts with the parsed `/api/workspaces` answer on every 2 s poll), a small "Unread" header plus one `.md-ur` row per file labeled by the send's `title` when it has one, else its base name (the relative path in the `title`); the rail widens past its 46 px bookmark column to its rows while the group shows, and the rows re-render only when the list changes (a rebuild every poll would swallow a click mid-hover). A row click serves the file through the normal open flow, the row leaves at once (optimistic: the next poll confirms, a poll answer already in flight cannot bring it back until a newer mtime, and a refused serve rolls it back the same way, for a file the serving route answers 404) and the file becomes a normal open-pane entry. The group is per workspace like the registry: a switch swaps the rows, a reload rebuilds them from the server while the open registry starts empty.
  - Exactly one pane is visible at a time (`role=tabpanel`, the rest hidden); the pane column `#mdPanes` is the one scroll region with its own visible bar (the squads F10 exception: `scrollbar-width` and `scrollbar-color: auto` plus webkit track and thumb, squads.css holds the precedent). Switching, docking and reopening save and restore each pane's scroll; a reselect of the open pane keeps its live position.
  - Docking: the chevron, the close cross and Escape all just close the dialog (`dlg.close()`), the pane DOM and the registry survive, nothing is discarded during the page session. A docked dialog is the idle Escape target: with no dialog open (the dlgkit stack owns the key while one is), Escape reopens it non-modal on the last active pane with its saved scroll and geometry, and a second Escape docks it again through the normal stack close. The `#docsPill` corner pill ("Docs" plus the open count, styled exactly like `#askPill`) shows while the dialog is closed and at least one file is open or the open workspace holds an unread report file (with no open file the count hides and the pill carries the ask pill's amber `unopened` dot, its title and aria-label saying the unread count in the tab dot's wording), hidden while the dialog is open or both are zero; it sits in `#pillRow` to the right of the Questions pill, and a click reopens the dialog non-modal on the last active pane with its saved scroll. The geometry is one shared page-lifetime value (not per workspace), nothing is persisted; the registries and panes are page-session state too (localStorage holds small settings only, never rendered document content that can go stale on disk), and they are per workspace through the same `#asks` sentinel mechanism as the ask dialog (`stream.js` wipes `#asks` on every connect; the gone sentinel plus the workspace id tells a switch from a reconnect, a switch swaps the rail and panes to the other workspace's own files and dialog state, a reconnect keeps everything). A page reload starts every registry empty.
  - Non-modal: movable by its head (pointer drag, clamped to the viewport), resizable by a corner grip (the `.dlg.wide` bounds, capped at the viewport minus 16); the z-index tier sits with the non-modal dialogs, and the geometry (like the registry) survives dock and reopen for the page's lifetime.
- `handlers`: one function per event type. To show a new event, add a handler here.
- Settings dialogs (Archived workspaces, Runner sources, Connections): a sticky `.dlg-head` holds the title and the shared `.dlg-x` close button (inline SVG, wired by one `querySelectorAll('.dlg-x')` handler), so a long body scrolls under it; there is no bottom CLOSE button.
  - The global Esc handler (`document.onkeydown`) ignores Esc while any `dialog[open]` exists, so Esc closes only the dialog and not the chat behind it.
- Archived dialog (`renderArchived`, `drawArchived`): rows are grouped by `project` (path; none = one "no project folder" group), groups newest-archive first (tie: project name), rows newest first.
  - `#archSearch` is built once in the HTML, outside `#archivedList`; `drawArchived` rebuilds only the list and reads the query from the input and the open groups from the in-memory `archExpanded` Set (default: all collapsed).
  - A non-empty query (case-insensitive substring of workspace or project name) shows matches with every group open and fixes the dialog height (`.searching`) so it does not jump.
  - `renderArchived` still returns early when the polled data is unchanged.
  - Tests open the dialog with `openArchive(page, name)`, which searches so the row is visible.
- Workspaces: `refreshTabs`, `menu` (right-click menus), archive dialogs, `switchTo`, `connect` (SSE). Zero workspaces is valid: `refreshTabs` then closes the stream, sets `WS = null` and `body.empty` shows `#empty` (NEW WORKSPACE, ARCHIVE when something is archived). Nothing creates a default workspace; the server never assumes one exists.
  - The reports dot: a workspace whose reading queue holds report files sent to the user with `send_report` and not opened yet (`.md` documents, screenshots and mockups: `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.pdf`; `summary().reports` is the queue size) shows a steady amber dot on its tab, the count in its title. Only a send queues: a file written into the shared folder lights nothing until an agent sends it. The user opening a queued file (its serving through `/api/local-file`, or the system open) takes exactly that file out; a resend of a changed file re-lights the dot. The dot shows for non-active workspaces too: the tab strip reads it from the 2 s workspaces poll, like the mail badge. The docs dialog's unread group holds the same set (see Docs dialog), from the same poll's `reportFiles`.
- `post()` for commands, `choose()` for modal choices, model/effort pickers, delete flow. The `#choice` bar lives in the standard `.dlg-foot` `.dlg-right` group like every other dialog: CANCEL leads the row, the caller's other choices keep their order, and the confirm choice (the caller's last plain choice, or its last one when every choice is dangerous) is rightmost with the pri fill; a danger choice keeps the warn look wherever it sits.
- Layout: `layout()` gives each of Jarvis's agents an angular sector sized for itself on the inner ring or its visible sub-agents on the two rings of its fan (`RING_GAP` apart, growing the inner radius until every neighbour is `GAP` apart). Long-stopped agents (nothing fresh in their tree for `IDLE_HIDE_MS`, the gray pool) sit one ring further out: an unfolded fan reads as a bright inner arc of fresh moons and a gray outer arc of stopped ones, and the top-level gray agents never join the ring at all; a click on the core's gray handle opens them as one gray tail behind the recent ones, so the two arcs never interleave. A node's link (`place()`) starts at its parent's edge; a gray pool link is trimmed clear of the core's own JARVIS name (the fresh cyan links keep their historic crossing of it, accepted behavior), and every link is trimmed clear of its own node's caption lines below its ring. A node's name is cut at 12 chars and, when the glyphs still run wider than the ring's inner width, squeezed onto it with `textLength` (`fitName`), so no name spills outside its circle.
- Pan, zoom, drag; folding a lead's sub-agents (automatic while none is `running` or `waiting`; a click stores an override in `jarvis.collapsed.<ws>` as `{ id: folded }`, dropped once the automatic state matches it, on live status changes only and by one pass at `ready`, since replayed history passes through old states).
  - The gray pool: every fan (a lead's, and Jarvis's ring of top agents) splits its children by the same `IDLE_HIDE_MS` clock as the auto-hide, so idle and stopped follow one rule. A folded node carries only its cyan badge, counting all children; an unfolded fan shows the newest revealed pages of its stopped moons on its gray outer arc, `GRAY_CAP` (3) per click. Every pool carries two gray controls, by zero rule: the rim badge, the parked `+N` on its parent's own rim (a lead's badge corner, the core's rim spot) while the pool is closed and the `−` that closes the pool fully while anything is open, the same rim spot at any depth of the reveal; and the arc-end remainder `+N` with what the open pool still hides, next to the last revealed moon, one click three more out, gone when nothing remains (a fully revealed pool carries the rim minus alone). With nothing expandable (the whole pool hidden by hand) neither renders. A faint dotted trail (`#grayArcs`, the pool's own gray ink over the ink guard) runs along each open gray arc through the revealed moons and ends at the remainder badge, or at the last revealed moon when nothing remains, so the arc never hangs in the air; it renders only while the arc is open and is gone with it on close. Reveals page newest first, by `since`, the start of the agent's current idle stretch, so the most recently stopped agents come out before day-old ones. The view state is per workspace and never saved: every fan starts open, the core's pool starts closed. Moons hidden by hand expand to nothing: the handle's `N` counts only what it can show and renders nothing at 0; the cyan badge counts the moons hidden by hand that are not gray. Gray agents dim their ring and link to the gray ink, the ring dashed and the link faint dotted, both a luminance step clear of the idle cyan; the label keeps its readable ink and only trades its model line for the age (`stopped · 2d`); the node's `<title>` keeps the full line. A node crosses into or out of the pool without events, so the 30 s pass re-checks it.
  - Jarvis's own badge, `#coreBadge`, hides only top agents whose whole group has been idle for `IDLE_HIDE_MS` (10 min, from each node's `since`), automatically above `JARVIS_FOLD_AT` agents, under the `arbiter` key; the core's gray handle `#coreGray` counts only what it can reveal (a gray top hidden by hand is out of the pool until Show all agents clears the entry), so a visible parked badge is never dead. The two are separate groups with separate state: the core's rim badge is the parked `+N` on the core's rim while its pool is closed and the `−` that closes it fully while open, the same rim spot at any depth of the reveal; the arc-end remainder `#coreGrayMore` carries what the open pool still hides at the gray tail's end, and the dotted trail threads the tail to it; the gray clicks leave the cyan fold state and hand-hides alone. The cyan badge renders only while it means something: `+N` while it hides fresh agents, its minus while the hide would still take someone (`hideableIdle()`: a fresh idle at any level, a dimmed or stopped moon of a visible lead, or an open core pool, which the cyan click closes too), and nothing at all when the action would be a no-op. A selected gray top stays out of the pool's hiding either way.
  - "Hide idle agents" hides idle agents at any level, and the menu item and the `#coreBadge` minus are the same full-reach action (`hideIdle()`, offered and rendered while `hideableIdle()` says it would still take someone): the fresh idles (idle top groups, the fresh idle moons of the busy leads that stay), the gray moons of visible leads, and the core's gray pool behind its parked handle, the whole stopped generation at once. The `#coreBadge` click (`toggleJarvis()`: show-all with anything fresh hidden, else the same `hideIdle()`) shows only the fresh agents hidden by hand and leaves the pool open or closed as it is. Groups hidden by hand or by the auto-fold keep their moons: only a visible lead's moons get entries of their own.
  - Agents hidden by hand, tops and moons alike, live in `jarvis.hidden.<ws>` as `{ id: hide time }` until they or one of their sub-agents turn busy after that time (by event `at`, so replayed history from before the hide never unhides; entries stored as `true` before hide times existed are read as hidden at page load), or Show all agents clears the whole store (offered while any hand entry lives, a gray one included, `handHidden()`), so a hand-hidden gray agent is never locked out of its pool: the pools count it again the moment its entry is gone.
  - Folded nodes get `.folded` and `hidden`, are skipped by `fit()` (the shown gray handles are not), and pulses use their lead instead.
  - Panel geometry (all four edges resize, header moves, per workspace in `jarvis.panel.<ws>` in `localStorage`, double-click resets to the stepped default).
  - The VIEW filter (`jarvis.view.<ws>` in `localStorage`, inherited from parent to child; its `ts` option, off by default, shows each log line's event `at` as HH:MM, with the date when not from today, inline before the line through `data-ts` and a CSS `::before`, so lines from before `at` existed show nothing).

- Chat panel geometry (`setPanel`, `PANEL_MIN_W` 440, saved per workspace in `jarvis.panel.<ws>`): the width is clamped to at least 440 px (the CSS still caps it at the window width minus 32 px, so a narrower window overlays the panel instead of squeezing it).
  - A workspace without a stored geometry starts at a stepped default width, a pure function of the viewport so the metric tiles fill whole columns: 650 px under 1600 (3 tile columns), 774 px at 1600-2199 (4), 962 px from 2200 (5).
  - A switch re-applies the geometry of the workspace switched to; a legacy global `jarvis.panel` key seeds the workspace open once and is then ignored.
  - The header is a flex row: the name, then the metadata inline after it (`#pmeta`, a 14px ink gap after the name - the size of the header's left padding, 2px of air after the line so its ellipsis never touches the first button cell - and no separator glyph, the ` · ` stays between the metadata items).
  - The metadata items: model, effort, cost with the sum and ceiling, context as `ctx <current>k/<cap>k/<window>k (<p>% of the window)`, muted normally, amber (`full`) over the model entry's soft bound, red (`over`) over its hard cap.
  - The figure is the line's last part and gives up its room with the rest of it: the whole line is one flexible item that ellipsizes as one when the panel is narrow, nothing in it is protected; the header padding is a symmetric 8px top and bottom.
  - Then fixed button slots flush right - `[VIEW][COMPACT or STOP][RESET or DELETE][X]` - where a slot whose button does not apply holds an invisible ghost of its width (`syncStop` in `public/js/title.js`), so nothing ever shifts x.
  - STOP, COMPACT, RESET and DELETE ask twice (`askTwice`, the pipelines dialog's constants): the first click fills the slot with the state color (STOP and DELETE red, COMPACT and RESET amber) and reads `Confirm?`, a second click after the 300ms double-click guard fires.
  - The arm disarms after 3s on its own, and an arm never survives a switch of agent or a closed panel; the node menu's `Delete agent…` arms the same way in place (`menu()`'s `askTwice` item flag).
  - The X is a 14px SVG cross.
  - The row is one line at any width down to the 440px minimum, it never wraps: when space is tight the metadata line gives up its room first (flex-basis 0: ellipsized, then gone to nothing), the name ellipsizes only after the metadata is already gone, and the buttons never shrink, never hide, never move; the tooltips keep the full texts.
  - A right-click on an agent surface (graph node, `#core`, the chat header of the selected agent) opens the menu with `Copy hash id`, which copies the server id (`copyText` in `util/toast.js`, the tooltip previews the id; the arbiter's own id is the fixed role name shared by every workspace, so the core and the arbiter's chat header copy the workspace id instead); the same `menu()` as everywhere.
- Panels (`PANEL_KINDS`, `renderPanels`, `handlers.panel`, `panel_removed`, `panel_status`, `runner_source_proposed`, `runner_source_decided`): `#panels` sits above `#log`, only for the arbiter with at least one visible panel.
  - A kind is one `PANEL_KINDS` entry `{rank, summary, render(el, data, status, act, ctx), buttons?, collapsed?, stale?, rowSel?, zoneRows?, keepRows?}`; `act(action, args)` posts `/panels/action`; an unknown kind gets a plain fallback.
  - A `panel` event replaces the panel's record in `panelMap` with a fresh one that reuses the DOM nodes, so a record captured in a closure (a button's `ctx`) goes stale mid-flight; `ctx.rerender` therefore clears the sig of the CURRENT record through `rerenderOf`, never of the captured one: a stale clear leaves the live record's sig matching, `updateBlock()` skips the redraw and a busy button would never come back (the Check now spinner once wedged exactly so, until a minute boundary repainted it).
  - A kind with `keepRows` (Jobs, Metrics) renders into a body it owns: `updateBlock()` skips the body wipe and the kind reuses its row list across redraws, rebuilding only the rows whose data changed, so a poll tick redraws the panel around a hovered row without replacing it and :hover (also a press in progress) survives; Jobs keeps the last drawn `li` per row key with the signature of its data on the list (`ul._jr`) and rebinds the drag and remove handlers every render; Metrics keeps the last drawn collector card per source name with the signature of its shape on the list (`.ms-list._ms`, the metric set and order, the groups, the label, the state, the source names the drag closures capture) and moves the per-poll values, states, sparkline plots and the tag time in place through per-row `_upd` updaters, so a value-only poll touches nothing else: a block the pointer rests on keeps its element and its open `.sp-tip` (the render sweep drops only the tips of rebuilt plots, found by the `_box` backref on the tip). A shape change rebuilds that card; a source-list change rebuilds them all.
  - Every expanded section is a zone: `rowSel` (a selector, or a function of the body) names its snap rows (jobs and pipeline `li.jr`, metrics `.mt, .grp`, checklist `.ci`), `zoneRows` the auto-height maximum in those rows (jobs 8, pipeline 6, metrics two tile rows in tile mode or ten rows in list mode, checklist none: the full content).
  - `updateBlock()` and `refitZones()` set each body height through `zoneH()` (a stored `h` wins and is snapped with `snapPx()`: the greatest row bottom at or below the wanted height, never less than the first row, free above the last row where no row is cut), and a double-click on the divider (`.pn-grip`, `role=separator`, `aria-label` "Resize <title>", a `.pn-tip` counts the rows during a drag) removes the stored height of its zone.
  - `fitZones()` fits the stack into the `#panels` cap by shrinking the bottom-most zone first, never below two rows; when every zone already sits at that floor and the stack still overflows (tall fixed-height tiles can price the metrics zone's two rows past the cap), a second pass drops the floor to one row, so the log keeps its room and no overshoot is left for flexbox to shave off rows (each zone's chrome is measured off the live boxes: the head, the divider and the rule above every zone but the first); a drag's growth caps at the dock room on a whole row, so the stored height never cuts a row mid-drag either.
  - A zone's bottom edge is the last row's own border over the divider strip: the divider (`.pn-grip`) keeps its 1px border box for layout but paints it transparent at rest, so a snapped zone bottom reads as one 1px line, and the existing hover and drag rules light the divider cyan as the resize affordance; there is no bottom fade, the whole-row fit and the scrollbar mark the fold; one ResizeObserver on `#panels` reruns the whole fit.
  - Collapsed, hidden, dragged heights and row order are a browser preference in `jarvis.panels.<ws>` (`{panelId: {collapsed?, hidden?, h?, order?}}`); the VIEW menu has a Panels group (one checkbox per panel) to hide and show panels.
  - Grid panels (Jobs, Pipeline) share one column system: `COLS[kind]` lists `{key, v (the `--col-*` variable), def (default track width), label, pin?}` per column in default order.
  - `colsApply()` writes the track list `--tracks` (CSS: `grid-template-columns: var(--tracks)`, each track `minmax(0, var(--col-*, def))` except a content-sized (`def: auto`) column without a stored width, whose track is `minmax(<its header label plus 20px, plus the 13px row padding when it is first>px, var(--col-*, auto))` so a narrow dock scrolls sideways instead of squeezing it under its label).
  - The first track also holds the row's 13px left padding (`ROW_PAD`: `.jr` is padded 13px, a cell has 10px of air, together 23px), so `colsApply()` and `colResize()` add 13px to the variable, and to the default when that is in px, of whichever column is first; a width stored by name is the column's own whatever its place.
  - `colResize()` puts a `.pn-cr` handle on each column's right edge (wide layout) at the track edge read from the grid's computed `grid-template-columns`, so a column without cells has one too (stacked 6px right of the previous handle); a drag stores the width that fits next to the other columns; a resize has no header floor (the user asked for no restriction: 0 is the only lower bound, the label then truncates like a cell; the floor bounds only an untouched default track); handles are focusable separators, ArrowLeft/ArrowRight resize (Shift: bigger step); an emptied entry is removed.
  - Widths are per panel in `jarvis.cols.<ws>.<panelId>` as `{key: px}` (not in `jarvis.panels.<ws>`); the Jobs panel keeps one column state per workspace: the key id is `jobs` (`kind.colsId()`, passed as `ctx.colsId`; junk under a `jobs@<source>` key is ignored); a drag sets the variable, double-click removes the key; junk in storage reads as no widths.
  - Column order: `colHead()` (called at the end of both `render()`s) prepends `li.ch`, a subgrid header row with one `span.chc` label per movable column in track order (sticky, wide layout only, padded like a row so a label sits over its cells; the labels (`.chc`) use `contain: inline-size` and `text-indent` instead of padding, so a label never widens its track; a column without cells and without a saved width keeps its header floor (its label whole, so the label stays a visible drop target; a saved width keeps the width the user chose), a 0-wide label is out of the tab order (`tabIndex` -1, set in the placement) and Alt+Arrow steps over it; the resize handles lie under the header row, so they work on the rows only), to the panel's first grid list that has rows.
  - A press on a label moves a drag (window `pointermove`/`pointerup`, no pointer capture: a redraw replaces the labels mid-drag, `cdrag` = `{id, key}` keeps the dragged one of that panel marked); a `.pn-cd` line in `.pn-wrap` shows the drop place; Escape once a drag has started (capture phase, so the page's own Escape does not fire; before that it passes) or a cancel drops nothing; Alt+Arrow on a focused label moves it one place; double-click restores the default order (there is no key for it).
  - The order is kept per panel in localStorage `jarvis.colorder.<ws>.<panelId>` as `[key]` (removed when it equals the default); `colsOrder()` reads it: names that are no column or repeat are ignored, columns it lacks follow in default order, a `pin` column (the Jobs cross) stays last and is not movable, junk reads as the default; `colResize()` finds a column's track with the same `colsOrder()` (`.pn-cr[data-col=<key>]`).
  - Hidden columns: `jarvis.colhidden.<ws>.<panelId>` as `[key]` (`colsHidden()`: unknown, pinned and `essential` keys are dropped, junk reads as none; any toggle saves the whole list, `[]` included, and Reset removes it).
  - Until that key exists a grid panel hides its empty columns: `updateBlock` collects the columns with no cell content after each render into `colsDef` and redraws once when the set changed, `colsHidden()` reads it as the default; `colsShown()` is the order without them and is what `colsApply()` (tracks, `--g-<key>`, and `data-hide="<keys>"` on the panel body) and `colResize()` (`pos()`, a hidden column has no handle) use; `colHead()` makes no label for them.
  - Each `COLS` entry has `cell` (selector of its cells): a generated style sheet hides `.pn-body[data-hide~=key] :is(cell)` in the wide layout only, and the popover marks a column `empty` when none of its cells has content; `essential` (Jobs `name`) cannot hide; the Pipeline `ticket` column is not essential, so it hides like any other (an empty ticket column also auto-hides until an item carries a ticket). A hidden column's `--g-<key>` is `1 / -2` (`1 / -1` without a pinned column).
  - The Jobs Detail cell is the one `.jx` extras box (detail, error, failed chip, stale note), so a hidden Detail hides all of it with the column: a full-row span would paint the error over the Job title and the chip over the Time cell, and the empty-column auto-hide keeps Detail up while any run carries one of the extras, so an error never renders over its row.
  - When the flexible (`1fr`) column is hidden or has a saved width `colsFill()` adds an extra `minmax(0, 1fr)` track before the pinned column (else last) that takes the freed room, so an empty `auto` column keeps only its header floor; `colsTrackOf()` maps a column to its track (the filler shifts the later ones) and is what `colResize()` uses.
  - The header row also holds `.cb-fade` and the columns button `.cb`, a compact icon-slot in the pinned last track (a fixed 24px track so it never widens the grid; a 19px button inside the 22px row (21px of fill and its 1px rule), a centered "#" glyph with the count of hidden columns as a round notification dot overhanging the button's top-right corner, the word "Columns" in its `aria-label` and `title` only).
  - `colsButton()`/`cpopOpen()`/`cpopSync()` drive one popover `.cpop` (child of `body`, `position: fixed`, shared by all panels, state in `cpop`): a toggle saves and calls `ctx.rerender()` (one synchronous redraw); the popover (`role=dialog`, id `cpop`, the button has `aria-haspopup="dialog"` and `aria-controls`) follows the new button, is rebuilt only when what it shows changed (keeps focus on the same control, Reset included); Esc (capture phase) closes it and refocuses the button; Tab out, click outside, folding (also a panel that folds itself, `collapsed` is checked at every redraw), removal of the panel or a narrow container close it; `Reset columns` removes the hidden, order and widths keys.
  - `.pneed` and `.err` of a pipeline item span `1 / -1` with an indent, an `.err` of a job sits in the detail column: both whatever the order. A new grid kind adds its `COLS` entry and the tracks and `grid-column`s as `var(--tracks)` and `var(--g-<key>)`, nothing else.
  - `.pn-body` has `scrollbar-gutter: stable`: the scrollbar of a panel dragged below its content height would otherwise take its width from the grid and move every right-aligned cell and handle (`e2e/panels/panel-scrollbar.spec.ts` runs with classic scrollbars, which Playwright hides by default).
  - Tab badges come from `summary().panels`. The approval card (`showProposal`) and the Runners dialog (`runnersView`/`renderRunnerSources`, the `Runners…` entry of the Settings menu and the Runners tab of Workspace setup) use `/api/runner-sources*` and `/api/runner-sources/enabled`. `loadProvFiles()` fetches `/api/runner-sources/files` and Approve (card and dialog) stays disabled until it succeeds; the SETTINGS button (`#gear`, top right, outside the scrolling `#tabs`; its menu holds Archived workspaces…, Runners…, Metric collectors…, Connections… in that order) gets an amber dot and a title with the count of the approval cards in `#asks` plus the promote panes of the Questions dialog (`pendingProps` in `runners.js` spans `#asks` and `#askDlg`).
  - All text goes through `textContent`; the `checklist` renderer is read-only (a state marker per row, no checkbox, no `act()` call).
  - Tests: `e2e/panels/panel-columns.spec.ts` (screenshots: `SHOTS_DIR=<folder> npm run shots:panels`).

During the snapshot replay `replaying` is true, so pulses are not animated. `ready` ends the replay.

## Telegram bridge

The user-facing page, with setup, every setting and troubleshooting, is [TELEGRAM.md](TELEGRAM.md); this section is the design and the wiring.

- `src/telegram/telegram-bridge.ts` (`npm run telegram`) is a separate process with no dependencies, not part of the server. The server knows nothing about it, so the loopback-only invariant holds; it opens no listener.
- It is a client of the public HTTP API on loopback (`GET /api/workspaces`, `GET /api/events?ws=`, `GET /api/health` for the first event only, `POST /api/say`, `POST /api/workspaces` and `POST /api/intent/create`, with the `Origin` and `content-type` headers every POST needs) and a long-polling Telegram bot (`getUpdates`, `timeout` 50, `allowed_updates ["message"]`). Behavior, commands, message formatting, security and limits: [TELEGRAM.md](TELEGRAM.md).
- The chat is a forum supergroup (`getChat` must report `is_forum`, else the bridge exits): each workspace has one topic, made with `createForumTopic` (name = workspace name, at most 128 characters; the bot needs the Manage Topics admin right); `sync()` runs every 10 s, gives new workspaces a topic and starts or stops a reader per workspace. A topic deleted in Telegram (`thread not found` on send) is forgotten and made again by the next sync.
- State (the `workspace id -> message_thread_id` map, the update offset and the per-workspace event cursor) lives in `<data dir>/telegram-bridge.json` (mode 0600, tmp file + rename, ignored when `chat` differs from `TELEGRAM_CHAT_ID`), so a restart reuses topics and does not replay updates; the offset is saved before an update is handled, so a crash drops that update instead of running it twice. `<state file>.lock` holds the pid of the running bridge: a second copy refuses to start, and a lock of a dead pid is taken over atomically (a live lock taken in between fails the start). `getUpdates` answering 401 (bad token) ends the process; a 409 is retried (after 2 s, 5 s, then every 10 s, because Telegram holds the previous long poll for up to about 50 s after a quick restart) and only a 409 that lasts the whole budget ends it.
- An archived workspace emits an `archived` event on the workspace bus after the move (live streams only, not logged, the UI ignores it); the bridge's SSE reader answers it with a `kick` that ends the wait of the sync loop (kicks during a sync merge into one more run), so the topic goes at once; the 10 s sync is the fallback for a bridge that was down.
- `server.ts` calls `startTelegram()` (`src/telegram/telegram-autostart.ts`) at the end of the module, right after `listen()` is called and before it has finished, when `resolveFlag('JARVIS_TELEGRAM').enabled` is true (`src/server/env-flag.ts`, same resolver as `JARVIS_VOICE`: `1` on, `0` off, unset or empty falls through; order shell, then env file, then off; any other value logs one warning per name and source and falls through; `local-env.ts` hands the parsed env file to it, because Node's `loadEnvFile` never overrides a set variable and so hides a file value behind a bad shell value).
- The bridge is spawned with `setpriv --pdeathsig TERM` when available, killed on `exit`, `SIGTERM` and `SIGINT`, and its stderr is logged line by line with a `telegram:` prefix. It never throws: a failed spawn or a nonzero exit is one log line and no restart. Exit code 75 (`LOCK_EXIT`, also for the lost lock race) means another bridge holds the lock: it is retried 3 times, 2 s apart (a restarted Jarvis meets the old bridge still draining), then logged as such. The child env gets `JARVIS_URL=http://127.0.0.1:$PORT` unless `JARVIS_URL` is already set. `startTelegram` returns `{ pid, done }`.
- Tests: `test/telegram/telegram-autostart.test.ts` (priority and failure paths with the real bridge as a child), `test/server/create-intent.test.ts` (the shape check of the model's answer), `test/telegram/telegram-bridge.test.ts` (the bridge against a fake Telegram HTTP server and a fake Jarvis, plus one run against the real server with the fake SDK). Tests never contact Telegram.

## Configuration

| Variable | Default | Effect |
|----------|---------|--------|
| `PORT` | `7777` | HTTP port (server and launcher) |
| `JARVIS_RESTART_GRACE_S` | `30` | Soft restart (`jarvis restart` while up): seconds the old server waits for running agent turns to finish before it interrupts them; `0` cuts at once |
| `JARVIS_CLAUDE_TMPDIR` | `~/.cache/jarvis/claude-tmp` | `CLAUDE_CODE_TMPDIR` for agent sessions (an explicit `CLAUDE_CODE_TMPDIR` wins); `off` keeps `/tmp/claude-<uid>` |
| `JARVIS_TMP_MAX_AGE_H` / `JARVIS_CLAUDE_TMP_MAX_AGE_H` | `24` / `168` | Sweep age of test leftovers / of stopped agents' claude dirs |
| `JARVIS_TMP_MIN_FREE_PCT` / `JARVIS_TMP_CHECK_MS` / `JARVIS_TMPGUARD` | `10` / `60000` / on | Warning threshold, check interval, `0` turns the guard off |
| `XDG_DATA_HOME` | `~/.local/share` | Data dir is `$XDG_DATA_HOME/jarvis`: `squads.json`, `runners.json`, `metric-collectors.json`, `pipelines.json` and all workspace state |
| `XDG_CONFIG_HOME` | `~/.config` | Config dir is `$XDG_CONFIG_HOME/jarvis`: `connections.json` (secrets, mode 0600), `pins.json`, `runner-sources/`, `env` |
| `JARVIS_PERMISSION_MODE` | `auto` | SDK permission mode: `auto`, `acceptEdits`, `default`, ... |
| `JARVIS_ENV_FILE` | `$XDG_CONFIG_HOME/jarvis/env` | Optional `KEY=value` file loaded by `src/server/local-env.ts`, the first import of `server.ts` and of `bin/jarvis.mjs`, so every module and the CLI (`PORT`, `XDG_DATA_HOME`) see it; set variables win, missing file = no change. Tests point it at `/dev/null` |
| `JARVIS_FAKE_SDK` | unset | Tests only: path of a module whose `query()` replaces the SDK's (`e2e/fake-sdk.ts`). Swaps the SDK module before anything else loads; a config file cannot express it |
| `JARVIS_VOICE`, `JARVIS_VOICE_*` | unset (off) | Voice input and its tuning, test stubs included. The full table is in [VOICE.md](VOICE.md#configuration) |
| `JARVIS_OPEN_ITEMS` | `1` | `0` turns off the Open items panel and its prompt text (no source, no watcher) |
| `JARVIS_MEMORY` | `1` (on) | `0` disables agent memory: every memory setting, tool and prompt line disappears |
| `JARVIS_GLOBAL_MEMORY_DIR` | `~/.claude/jarvis-memory/global` | Overrides the global memory tier dir; tests and e2e point the global tier at a throwaway dir with it |
| `JARVIS_FORMATS_FILE` | unset | Tests only: a JSON file `{spec?, manifest?, collector?}` with `current`, `supported` and `changes` per format that replaces the format table (`src/formats.ts`), read at every use, so a test can make a file "older" without a real bump. Never set it in real use |
| `JARVIS_OPEN_CMD` | `xdg-open` (`open` on macOS) | Program that opens a clicked file (see Web UI, local-file) |
| `JARVIS_VERIFY_GATE` / `JARVIS_VERIFY_GATE_TIMEOUT_S` | unset / `600` | The verdict gate and its time limit: [HARNESS.md](HARNESS.md#gate) |

Model, effort, ceiling, reset, plugin and session-limit settings live in the two config files, not in env flags; see [CONNECTIONS.md](CONNECTIONS.md). The env exceptions that locate or load files are `XDG_DATA_HOME` and `XDG_CONFIG_HOME` (they locate the files), `JARVIS_FAKE_SDK` and `JARVIS_ENV_FILE` (above); `PORT`, `JARVIS_VOICE*`, `JARVIS_TELEGRAM`, `JARVIS_OPEN_ITEMS`, the verdict-gate, tmpguard, limit, perf and local-file flags stay as they are (other features).

### Connections config

`connections.json` (`$XDG_CONFIG_HOME/jarvis`, mode 0600) is the secret half: gateways, keys, models, reset percents, pricing, effort maps and `claudePath`. Validated at server start (before it listens) and at every API write; the store is re-read at every call. Not auto-created; a missing file means login only, a must-have-invalid file stops the boot. Field rules: `src/agents/connections.schema.json`; the user page: [CONNECTIONS.md](CONNECTIONS.md).

### Squads config

`squads.json` (`$XDG_DATA_HOME/jarvis`) is the plain-data half: squads, roles, logists, the MCP catalog, the plugins list, the logist TTL and cap, and the regular agents' idle TTL. A missing file is auto-created from `templates/squads/squads.example.json`; validated at server start (must-have faults exit 1) and at every API write. Field rules: `src/agents/squads.schema.json`; the user page: [CONNECTIONS.md](CONNECTIONS.md).

### Runners config

`$XDG_DATA_HOME/jarvis/runners.json`, read once at server start and validated against `src/runners/runners-config.schema.json`; a missing file is created from `templates/runner-source/runners.example.json`. Must-have faults (`version`, `enabled`, `paths.sourcesDir`, `limits.maxProcesses`) exit 1; others warn and use the default. Field details: [RUNNERS.md](RUNNERS.md).

### Metric collectors config

The same pattern, independent of runners: `$XDG_DATA_HOME/jarvis/metric-collectors.json`, read once at server start, validated against `src/metric-collectors/metric-collector-config.schema.json`, a missing file created from the example. Must-have faults (`version`, `enabled`, `paths.sourcesDir`, `limits.maxConcurrent`) exit 1. `enabled: false` turns off the whole feature: no polling, no collector tools or prompt text, no Metrics panel. Field details: [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md).

### Pipelines config

The same pattern: `$XDG_DATA_HOME/jarvis/pipelines.json`, read once at server start, validated against `src/pipeline/pipelines-config.schema.json`, a missing file created from `templates/pipelines/pipelines.example.json`. Must-have faults (`version`, `enabled`, `limits.maxPool`) exit 1; others use the default (`limits.gitTimeoutMs` 120 s, `limits.maxItems` 500, `defaults.pool` 1). `enabled: false` turns the whole feature off: no pipeline tools or prompt text for the arbiter, no pipeline panels. There are no env flags for pipelines; the spec catalog is per workspace, `workspaces/<id>/pipelines/` in the data dir. Field details: [PIPELINES.md](PIPELINES.md#settings).

## Invariants you must keep

1. **Never lose user work.** Deleting or archiving never removes uncommitted changes silently and never deletes `jarvis/<id>` branches or the project folder. New destructive actions should follow the same pattern: refuse, show what would be lost, offer commit or an explicit confirmation.
2. **The event log is the source of truth.** Any state that must survive a restart must be emitted as a persisted event and handled in `restore()`. Live-only state goes into `TRANSIENT`.
3. **Loopback and origin check.** Agents run tools on your machine. Do not bind to `0.0.0.0` and do not relax the `Host` or `Origin` check without adding real authentication.
4. **Agents get minimal user config.** Adding more from `~/.claude` multiplies token cost for every turn.
5. **No build step.** Server runs `.ts` directly, UI is one static HTML file. Keep it that way unless there is a strong reason.
6. **Depth limit.** `MAX_DEPTH` stops agent trees from growing without bound.
7. **The server runs git on config agents can write only with hooks and fsmonitor off.** A notes folder has its own real `.git` (so it is an IDE VCS root); `notesGit()` runs git there with `core.hooksPath=/dev/null` and `core.fsmonitor=false` and never looks into repos nested inside it. Agent worktrees use an explicit `--git-dir` derived from `a.repo` plus the worktree name (see Notes folder and Workdirs). Known gap: filter drivers, `include.path` and `gpg.program` in a planted notes `.git/config` are still read.
8. **A reset only swaps the arbiter's session.** An arbiter context reset never moves or stops agents, the board or the event log.
9. **New-layout notes files are create-only for the server.** The templates in `workspaces/<id>/` are written with `O_EXCL|O_NOFOLLOW` and never rewritten, `workspaces/index.md` is replaced whole by a rename from a random temp file, and the server never writes `open-items.md`. The only exceptions are `index.md` and the legacy `journal/` sync. Details: [NOTES.md](NOTES.md#known-limits).
10. **Voice is off by default.** Without `JARVIS_VOICE` nothing voice-related loads, runs or is routed. Details, including the audio-privacy rules: [VOICE.md](VOICE.md#privacy).
11. **The server runs only approved runner source code.** Hash-pinned files in the runner sources folder, never from notes folders, project folders or worktrees. Agents propose; only the user approves, in the UI. Agents pass ids, never commands or paths to run. A runner source is read-only and deterministic: no LLM, no agent, no `claude` process. Its output is untrusted: validated, capped, shown as text and quoted in a marked block for the arbiter.
12. **Jarvis never rewrites or migrates a file the user wrote.** A spec or manifest of an older format version is read as it is (when the bump kept a reader) with a warning, or refused with the changes since it; the user migrates by hand ([FORMAT-CHANGES.md](FORMAT-CHANGES.md)). A pipeline run keeps the spec version it started with (`startedVersion`, event member `specVersion`); a runner source approval keeps `manifestVersion`.

## Recipes: common changes

### Add an MCP tool for agents

In `jarvisTools()` in `src/agents/agents.ts`, add a `tool(name, description, zodShape, handler)` to the board list (everyone), the report list (everyone, `send_report`) or the team list (arbiter and leads). Add `mcp__jarvis__<name>` to `BOARD_TOOLS`, `REPORT_TOOLS` or `TEAM_TOOLS`, otherwise the SDK asks for permission each time. If the tool changes state the UI shows, `emit()` an event.

### Add a new event type

1. `emit('my_event', {...})` in `src/agents/agents.ts`.
2. If it should not survive a restart, add it to `TRANSIENT`. Otherwise handle it in `restore()` when it changes `Agent` state.
3. Add `handlers.my_event` in `public/js/events.js`.

### Add an HTTP command

Add one line to the `commands` table in `src/server/server.ts`. Return a value for a JSON response or `undefined` for 204. Throw for 400, or throw `DirtyWorktree` for 409 (its `canCommit` becomes the `x-can-commit` header). Expose the function from the object returned by `createWorkspace()` if it is per-workspace.

### Change how agents behave

Edit `ARBITER_PROMPT`, `LEAD_PROMPT` or `BOARD_PROMPT`. Each repo an agent works in can also have its own `CLAUDE.md` and `.claude/settings.json`, which agents load (`settingSources: ['project', 'local']`).

### Add a model to a connection

Add a model entry to the connection in the Connections dialog (or edit `connections.json` by hand): the id exactly as the gateway knows it, `capabilities.vision`, `capabilities.websearch`, optional `contextWindow`, `reset` percents and `pricing`. An optional `label` renames it in the UI only (agent cards, node lines, pickers); without it the id shows. A role of a squad then names it by the id.

### Use another LLM provider or proxy

Add a connection in the Connections dialog (Settings menu) (see [Connections and squads](#connections-and-squads)). Without a connection, agents take `apiKeyHelper`, `env` (for example `ANTHROPIC_BASE_URL`) and `model` from `~/.claude/settings.json`; a connection overrides these for its workspaces.

### Raise the depth limit

Change `MAX_DEPTH`. Agents with `lead` at `depth < MAX_DEPTH` get team tools. Watch cost: every level multiplies sessions.

### Add a panel kind

The open-items panel is built by exactly these steps; read `src/notes/openitems.ts` and `src/notes/openitems-wiring.ts` next to them.

1. **Schema.** Define the kind's `data` shape and document it here (and in `RUNNERS.md` when a runner source feeds it). Open items: `{items: [{key, text, date, you, kind, reason?, check?}]}`.
2. **Source.** A module with no SDK import that takes the panels API as a parameter (`createOpenItems({panels, file})`). Call `panels.setPanel()` only when something changed; `panels.removePanel()` when there is nothing to show; `panels.setPanelStatus()` for freshness; Optional: `panels.onPanelAction(panelId, handler)` for the user's clicks (open items has no action, jobs does); a handler throws an `Error` with `status` 400 or 409 to reach the HTTP code. Keep the source of truth outside the event log if it exists elsewhere (the notes file), and rebuild from it at startup.
3. **Wiring.** In `createWorkspace()` start and stop the source (`syncOpenItems()`), gate it behind an env switch, and put prompt text in a pure `*-wiring.ts` that is added to the arbiter prompt only when the switch is on. If it changes the arbiter's world, queue a note and deliver it in front of the next message in `deliver()`. If the kind has a click action, do not wake the arbiter for it.
4. **UI.** One kind file in `public/js/panels/` registered in `panels/kinds.js` (`rank` sets the order, `rowSel` names the zone's snap rows and `zoneRows` its auto-height maximum) plus a stylesheet in `public/css/` linked from `index.html`, with existing tokens. Use `textContent`, no `innerHTML`. Do not add kind logic to `src/panels/panels.ts`.
5. **Docs and tests.** A README line, a USAGE section, rows in this file for events, routes, actions and env vars; a unit test of the source (`test/notes/openitems.test.ts`) and an e2e spec (`e2e/panels/panels.spec.ts` style, own workspace and temp folders).

### Add a runner source

A runner source is not code in this repo: it is a folder in `paths.sourcesDir` that the user approves.

1. Read [RUNNERS.md](RUNNERS.md). Start from `templates/runner-source/` (`SKILL.md`, `runner_example.py`, `manifest.example.json`, `examples/`). Field rules live in `templates/runner-source/schema.json`.
2. Write `manifest.json` (`mode: oneshot` or `daemon`, `{id}` once in `args`) and the program. No LLM, no writes, one item id from argv, one JSON object (oneshot: stdout; daemon: the file in `JARVIS_RUNNER_STATUS_FILE`, refreshed on `SIGUSR1`). Slow numbers go behind `--fields` (oneshot only).
3. Test it the way the server runs it: `node bin/jarvis.mjs runner-check <folder> <id>`. It must print `OK`.
4. Have it approved: ask the arbiter to `propose_runner_source` (needs a notes folder; the folder must not be inside one) and press Approve on the card, or place the folder by hand and press APPROVE in the Runners dialog (Settings menu). After a change to a file, approve again.
5. To change what runners can show, add a field to `Row` and the validation in `src/runners/runners.ts`, then to the jobs renderer in `public/js/panels/`, and to `RUNNERS.md`; adding an optional field is not a schema version change. To add a manifest property, change `schema.json` (with `title`, `description`, `x-allowed`), the rule in `runner-sources.ts` if it is cross-field, and the tests.

### Add a metric collector

Not code in this repo either: a folder in `paths.sourcesDir` of `metric-collectors.json` that the user approves, its own registry and manifest schema, no runner source involved.

1. Read [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md). Start from `templates/metric-collector/` (`SKILL.md`, `metric_collector_example.py`, `manifest.example.json`, `examples/`). Field rules live in `templates/metric-collector/schema.json`.
2. Write `manifest.json` and the program: one JSON object with a `metrics` array on stdout, exit 0, no ids, no state in Jarvis. No LLM, no writes.
3. Test it the way the server runs it: `node bin/jarvis.mjs metric-collector-check <folder>`. It must print `OK`.
4. Have it approved: ask the arbiter to `propose_metric_collector` (needs a notes folder; the folder must not be inside one) and press Approve on the card, or place the folder by hand and press APPROVE in the Metric collectors dialog (Settings menu). After a change to a file, approve again.
5. To change what a metric can show, add the field to `Metric` and `parseMetrics()` in `src/metric-collectors/metric-collector-output.ts`, the renderer in `public/js/panels/metrics.js`, `METRIC-COLLECTORS.md` and `templates/metric-collector/SKILL.md`.

### Bump a format version

A breaking change of the spec or the manifest (a field removed or renamed, a required field added, a changed meaning; an optional field is not one):

1. In `src/formats.ts` raise `current` of that format and add `changes[N] = {summary, migrate: [...]}`; add N-1 to `supported` only if the code still reads it (an in-memory adapter, the file is never rewritten), otherwise leave it out and Jarvis refuses the old version with the changes.
2. Add `## Spec N (from N-1)` (or `## Manifest N ...`) to `docs/FORMAT-CHANGES.md`: the same summary, one `- [ ] step` per `migrate` entry, before and after snippets. `test/formats.test.ts` fails when the two differ.
3. Update the places that state the current version: the table in `docs/FORMAT-CHANGES.md` ("Current versions"), "Jarvis is at `N`" in the version row of `docs/PIPELINES.md`, `docs/RUNNERS.md` and `docs/METRIC-COLLECTORS.md` (`currentVersionProblems()` in `src/formats.ts`, run by `test/formats.test.ts`, fails when one drifts), the three `SKILL.md` files (pipeline spec, runner source, metric collector), the templates and examples (`templates/`, `e2e/fake-runner-source`, test fixtures).
4. Add the tests of the new version; the format machinery itself is tested with a fake table (`test/formats-env.ts`).

### Add a UI action on an agent

Find the agent node `contextmenu` handler that calls `menu(ev, items)` in `public/js/nodes.js` and add an item. Call the server with `post('/your-command', {...})`.

### Retake the UI screenshots

Every UI change ships in, or reuses, a shot spec: see [SCREENSHOTS](SCREENSHOTS.md) for the commands, the `@docs` tag and the definition of done.

## Conventions

- Small and direct: no frameworks, no extra layers. Two runtime dependencies (`@anthropic-ai/claude-agent-sdk`, `zod`).
- Comments explain why, not what.
- Known limits are marked in code as `// shortcut: <limit>, <when to upgrade>`.
- Commits follow Conventional Commits (`feat:`, `fix:`, ...).
- After a change, run `npm run check` and `npm test`, and try it in the UI with a throwaway data dir (see [Running and checking](#running-and-checking)).

## Known shortcuts

Search the code for `shortcut:` for the current list. At the time of writing:

- Notes folder: conflicting edits by two arbiters and per-file commit attribution are limits of the design; see [NOTES.md](NOTES.md#known-limits).
- A non-git repo is used in place, without isolation.
- Conflict check (`src/agents/conflicts.ts`): it runs at the end of an agent's turn, not on every commit, so a commit made and conflicting mid-turn shows at the turn's end; it sees only committed work, and misses semantic conflicts that merge cleanly. A conflict is told once per pair and set of paths, and the told state is in memory, so a restart tells a standing conflict again after the next commit. Partners are live lanes only (working, or idle/error within `agentIdleTtlMinutes`): a conflict with a dead lane is never told, even right after a restart. Branches of agents not in this workspace are not compared.
- `a.repo` is trusted as the repo the server chose, but `spawn_agent` takes any `repo` path, so an agent can name a folder whose `.git` it controls (its own worktree, say, or a sub-agent of a plain-dir agent defaults to that dir); `git worktree add` and `wtGit()` would then read that repo. Restricting `repo` to the project and the parents' repos would close it.
- The whole event log of a workspace is kept in memory and replayed to each UI client; it should be rotated once it grows past a few MB.
- Runner source code is not isolated: an approved program runs with the user's rights, outside the permission checks; interpreters and libraries are not pinned (see `RUNNERS.md`).
- Unit tests (`npm test`, `test/**/*.test.ts`) cover the panels seam, runner sources, runners and open items (`panels`, `runner-sources`, `runners`, `runners-wiring`, `runner-queue`, `runner-log`, `runners-config`, `openitems`, `openitems-wiring`, `runner-template`; e2e: `runners.spec.ts`, `runners-daemon.spec.ts`, `open-items.spec.ts`, `panels.spec.ts`), the arbiter, agent and notes prompt wording and the TRUNCATED report marker (`prompts`), the git safety of the notes folder and agent worktrees (`notes`, `worktree`, `nested-repo`) and workspace logic: cost summary after restore (`cost`), intercom mail (`intercom`), journal slugs (`slug`), the notes layout, open-items parser, index and prompt builders (`notes-layout`), workspace order (`reorder`), recent folders (`recent`), the lead's model and effort cap (`clamp`), an empty registry (`empty`). The e2e tests drive the UI and agent sessions on the fake SDK, permission prompts, resume after a restart, `/compact`, streaming and error results included, but the fake follows the SDK's types and documented behavior, not recorded traffic: the exact messages around a compaction, the timing of deltas and what a resumed session remembers are not checked. Recording a real session and replaying it in the fake would close that.
- The launcher opens the browser with `xdg-open` (Linux) or `open` (macOS); on other systems open the URL by hand.

## Token report

`node scripts/token-report.ts [dataDir] [--workspace <id>] [--json]` reads the event logs (read-only) and prints per agent: turns, cost, input / cache_read / cache_create / output tokens, first and max context size; per agent the fixed per-spawn overhead (first `context` breakdown: system prompt, tools, MCP tools, memory files, skills); and the size of `routed`, `text` and `tool` events by type. Compare two runs by pointing it at two data dirs. `result.usage` is the SDK's per-turn main-loop usage (sub-agent and helper calls are not in it; `modelUsage` is cumulative), so the script sums it. Fixed overhead lists the `used` categories except `messages`. Token columns are `-` for logs written before `result.usage` existed.
