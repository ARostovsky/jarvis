# Pipelines

A pipeline sends items through a graph of agent steps without you in the loop. A spec file says where items come from, what the steps are and how a failed step is routed. Jarvis starts one agent per item and step, and you answer only when an item escalates.

Every spec field, its type and its limits are in `templates/pipelines/schema.json`: each property there has a title, a description and its allowed values. This page is the behavior reference. `templates/pipelines/SKILL.md` is the short instruction file for the agent that writes a spec: ask Jarvis for a pipeline and a builder agent reads it, writes the file and runs `jarvis pipeline-check`; it never starts the pipeline.

Contents:

- [Concept](#concept)
- [Spec fields](#spec-fields)
- [Where specs live](#where-specs-live)
- [Check a spec](#check-a-spec)
- [Start and arbiter tools](#start-and-arbiter-tools)
- [Watch steps and checks](#watch-steps-and-checks)
- [Steps without the arbiter](#steps-without-the-arbiter)
- [Script steps](#script-steps)
- [Escalation, caps and budget](#escalation-caps-and-budget)
- [Queue and pause](#queue-and-pause)
- [Spec reload](#spec-reload)
- [Pool and autoscale](#pool-and-autoscale)
- [Settings](#settings)
- [HTTP endpoints](#http-endpoints)
- [What you see](#what-you-see)
- [Restart and reset](#restart-and-reset)
- [Known limits](#known-limits)

## Concept

- An **item** has an `id` and a `title`, and may have a `link`, a `payload` (free text) and a `ticket` (an explicit ticket id for the panel Ticket column: trimmed, 1 to 200 chars; without it the column shows the id only when the item has an http(s) link, never anything read out of the title).
- A **source** makes items: `list` (fixed items, inline or from a file), `agent` (an intake agent fetches the next item) or `counter` (numbered items, never ends).
- A **step** is `agent` (Jarvis starts an agent for the item), `watch` (the item waits on the external status of one id) or `script` (a command works for the item and its exit code routes it; see [Script steps](#script-steps)).
- A step agent ends its report with a verdict: `verified`, `partial` or `failed`. The arbiter (the Jarvis agent of the workspace) reads the report and calls `pipeline_advance` with that verdict, unless the step runs without the arbiter (below). The `on` map of the step turns the verdict into a target: a step name or a terminal. A step may point back to an earlier step: that is a fix loop.
- Terminals: `done` (counts toward the goal), `skip` (the item ends and does not count) and `escalate` (the item waits for an answer).
- The **pool** is how many items are in flight at once. The **goal** is how many must reach `done`, or `all`.
- Jarvis checks every move against the spec. The arbiter supplies only the verdict and the values it read from the report.

## Spec fields

A spec is one YAML file. The parser rejects unknown keys. Validation errors read `<file>:<line>:<col>: <key path>: <message>`.

| Field | Default | Meaning |
|---|---|---|
| `pipeline` | required | Name, `[a-z0-9-]`, 1 to 40 chars. |
| `version` | required | Spec format version, `2`. Jarvis is at `2`; a spec of an older version (or none) is refused with the changes that name this file, a newer one is refused. See [FORMAT-CHANGES.md](FORMAT-CHANGES.md). |
| `description` | none | At most 200 chars. `pipeline_list` and the dialog show it. |
| `source` | required | One of three kinds, chosen by `source.kind`: `list` (inline `items`, at most `limits.maxItems` of [Settings](#settings), default 500, or an absolute `file` of JSONL lines, at most 8 MB; items are tracked by id, a reload starts every id not started before exactly once), `agent` (`source.agent` with `name` and `role`; `source.prompt` with `{{seen}}` and `{{goal}}`) or `counter` (`source.title` with `{{n}}`; needs a numeric goal). |
| `goal.done` | required | A number of at least 1, or `all` (the source ends and no item is in progress). |
| `pool` | config `defaults.pool` | Items in flight, 1 to `limits.maxPool` of [Settings](#settings). The panel stepper overrides it for a running pipeline. |
| `branch`, `base` | `hatari/{{item.slug}}`, `main` | Work branch of each item (must start with `hatari/` and contain `{{item.slug}}`); `base` is the branch work starts from and the collect step excludes. |
| `reports_dir` | a folder Jarvis makes | Absolute path for step reports. |
| `budget_usd` | none | See [Escalation, caps and budget](#escalation-caps-and-budget). |
| `arbiter` | `true` | Default for every step. See [Steps without the arbiter](#steps-without-the-arbiter). |
| `escalate.to` | `arbiter` | Who answers escalations. See [Escalation, caps and budget](#escalation-caps-and-budget). |
| `escalate.rules` | none | Routes one escalation by its `SIGNATURE`: the first rule whose pattern matches decides who answers it, or reruns the item into a step (`to: step:<name>`, an auto-heal). See [Escalation, caps and budget](#escalation-caps-and-budget). |
| `escalate.same_failure`, `escalate.open_escalations` | 3, 2 | The same failure signature on `same_failure` items pauses the pipeline (the same number caps auto-heals of one item); no new item starts while `open_escalations` items wait. |
| `start` | required | Name of the first step. It must be an agent or script step. |
| `steps` | required | Map of step name to step, at most 30. The fields of one step are listed below the table. |
| `checks`, `pool_autoscale` | none | See [Watch steps and checks](#watch-steps-and-checks) and [Pool and autoscale](#pool-and-autoscale). |

Fields of one step:

- `kind`: `agent`, `watch` or `script`.
- `arbiter`: the pipeline's value.
- `agent`: `name`, `role`, `effort`, `reuse`, `serial`. `role` names a role of the squad of the workspace, resolved into connection, model and effort at spawn time.
- `prompt` and `system_prompt`: no placeholders in `system_prompt`.
- `workdir`: `item` (the item worktree) or `none` (an empty folder).
- `command`: a script step's argv, one word per entry, never a shell line; see [Script steps](#script-steps).
- `timeout_s`: a script step's own command timeout. The default is `defaults.scriptTimeoutS` of [Settings](#settings).
- `status_source`: a watch step's runner source.
- `on`: a missing key escalates; a script step also routes exit codes and `else`.
- `max_attempts`: default 2.
- `on_exhausted`: `escalate`, `skip` or a step, never `done`.

Prompt placeholders, filled from the item and its history: `{{item.id}}`, `{{item.title}}`, `{{item.link}}`, `{{item.payload}}` (quoted, item text is untrusted), `{{item.slug}}`, `{{attempt}}`, `{{max}}`, `{{branch}}`, `{{base}}`, `{{reports_dir}}`, `{{rerun}}`, `{{prev_refs}}`, `{{last_report}}`, `{{ref}}` and `{{history}}`. An unknown placeholder stays as written.

Command placeholders of a script step's `command`, each filled into one whole argv word (never split, never through a shell): `{{item.id}}`, `{{item.title}}`, `{{item.link}}`, `{{item.payload}}`, `{{item.slug}}`, `{{branch}}`, `{{base}}`, `{{pid}}`, `{{ref}}`, `{{reports_dir}}`, `{{last_report}}`, `{{attempt}}` and `{{prev_refs}}`. An unknown placeholder stays as written.

A step agent ends its report with lines the next step needs: `REPORT: <absolute path>`, `REF: <external id>`, `SIGNATURE: <short failure class>`. An intake agent ends with `ITEM: <id> | <title> | <link>` and the item text, or `NO MORE ITEMS`.

## Where specs live

Specs live in the workspace data folder: `$DATA/workspaces/<id>/pipelines/<name>.yaml`, where `$DATA` is `~/.local/share/jarvis` (or `$XDG_DATA_HOME/jarvis`) and `<id>` the workspace id. The file name is the name you start by: `[a-z0-9-]`, at most 40 chars. A link that leads out of that folder is refused; the file must be a plain file (no symlink) of at most 64 KB. An absolute path to a `.yaml` file also works. No notes folder is needed for pipelines.

`templates/pipelines/` holds examples; copy one, edit the prompts, never edit an example in place: `tickets.yaml` (an `agent` source, a plan, code, review and test chain, fix loops), `module-migration.yaml` (a `list` source, `done: all`, a `watch` step on a CI runner source) and `benchmark-loop.yaml` (a `counter` source with a numeric goal, a pool of 8, a `watch` step on a benchmark runner source).

## Check a spec

```
jarvis pipeline-check <file|name> [--data <dir>]
```

- `<file>` is a path. `<name>` is a spec name, read from `<dir>/pipelines/<name>.yaml`, where `<dir>` is the workspace data folder (`--data`). It needs no server and no API, and uses the same parser as `pipeline_start`.
- Exit 0: valid (`OK <pipeline>: <n> steps, source <kind>, goal <goal>, pool <n>` plus `warning:` lines). Exit 1: invalid, one error line per problem. Exit 2: wrong usage.
- Warnings do not fail the check: an `agent` source prompt without `{{seen}}`, a step that is not reachable from `start`, a fix loop in which every step allows more than 2 attempts (a script step closes a loop through any of its `on` keys: an exit code, a verdict or `else`), text that looks like a secret, each `watch` step and each `check`, and `reuse` on a step with `workdir: item` or a name like a review.

## Start and arbiter tools

Ask Jarvis "start pipeline `<name>`". Only the arbiter has the pipeline tools. When an agent bound to an item reports, the server adds a `[pipeline <id>]` line to the report with the exact `pipeline_advance` call; the arbiter makes that call in the same turn, writes no chat text for plain moves, and never asks you. A step with `arbiter: false` moves its item without the arbiter.

| Tool | Arguments | What it does |
|---|---|---|
| `pipeline_start` | `spec` (name or absolute `.yaml` path) | Reads the file, checks it, copies it as a snapshot, creates the integration branch, starts the pool. Refuses an invalid spec, a missing `base` branch, a `watch` step or check whose runner source is not usable, and a spec turned off with "Disabled everywhere" ("<name> is disabled everywhere"). A second start of the same name gets the id `<name>-2`. Warns when another workspace with the same notes folder already runs a pipeline of that name. |
| `pipeline_start` | `pid`, `resume: true` | Resumes a paused pipeline. Refuses one that is not paused. The Resume button does the same without the arbiter. |
| `pipeline_list` | none | Lists the specs of the workspace data folder: name, valid or its first error, steps, source, goal, pool, description and where each runs. Starts nothing. |
| `pipeline_advance` | `pipeline`, `item`, `verdict`, `agent`, optional `report`, `ref`, `signature` | Moves an item after its agent reported. Refuses a verdict the step does not know, a finished item and a full pool. |
| `pipeline_advance` | `resolve`: `retry`, `skip` or `step:<name>` | Answers an escalated item, or reruns a skipped one (only while the pipeline runs; with no free pool slot the rerun waits and starts when a slot frees). The attempts reset. A rerun of a done item needs `rerun: true`. `retry: true` with `agent` runs the step again after a restart and uses no attempt. |
| `pipeline_advance` | `item`, `resolve: "done"`, `note`, optional `collect: false` | Finishes an escalated or skipped item by hand, also while the pipeline is paused. `note` (why) is required. The branch is collected as for any done item; `collect: false` skips it. Refused when it would reach a numeric goal while other items are in progress. |
| `pipeline_advance` | `item: "@add"`, `new_item`, optional `position` | Adds an item by hand to a running or paused pipeline. It starts at once when the pool has room, else it waits in the queue (also while paused: it starts on resume). Queued items start before any source item. Refuses a duplicate id and the id of an unstarted item of a `list` source. A `new_item` may carry a `ticket`, which the panel Ticket column shows. |
| `pipeline_advance` | `item: "@source"`, `verdict`, `new_item` or `exhausted: true`, `agent` | Routes the report of the intake agent of an `agent` source. `verified` with `new_item` adds the item (it may carry a `ticket` for the panel Ticket column); `verified` with `exhausted` ends the source; `partial` fetches again; `failed` pauses the pipeline. |
| `pipeline_status` | optional `pid` | The status table of one pipeline or all of the workspace. Shows one pool number (the effective value; `(auto)` while autoscale owns it), a `waiting, in start order:` block of everything that waits, and what a resume or the next start would begin. A changed spec file shows its drift note. |
| `pipeline_stop` | `pid`, optional `pause: true`, with `pause` an optional `reason` | Stops the pipeline and its step agents. With `pause`, no new item starts; the Pause button does the same without the arbiter. A `reason` lands in the pause note as `Paused by <agent>: <reason>`. |
| `pipeline_pool` | `pid`, optional `pool`, `auto: true`, `every` (or its alias `tickEvery`), `min`, `max`, `onShrink`, `onGrow`, `revert: true` | Sets the pool by hand (`pool` suspends the autoscale of a spec with `pool_autoscale` until `auto: true` hands it back), or tunes the autoscale: `every`, `min`, `max`, `onShrink` and `onGrow` write the workspace override layer of the spec, exactly as the dialog's manage route (the spec file is never written, the values apply from the next tick on, a restart with a new pid keeps them); `revert: true` clears the whole entry and the spec values apply again. Bounds as the spec's: `every` 60 to 86400 seconds, `min` and `max` 1 to `limits.maxPool`, `onShrink` and `onGrow` 0 or more. `revert` goes alone, an empty call names every option. The answer names what changed. |

The arbiter never runs `git merge`, never pushes and never deletes a pipeline branch.

- When an item reaches `done`, Jarvis collects its commits onto the integration branch `hatari/<pid>-fixes` (cherry-pick in a throwaway worktree; a conflict aborts and the item escalates with the git message).
- Each item works in its own worktree on its `branch`. The worktree goes at `done` or `skip` when it is clean; the branch always stays.

## Watch steps and checks

A **watch step** makes an item wait on an external status, for example a CI run.

- The step before it tells its agent to end the report with `REF: <external id>`. The move into the watch step carries it as `ref`, and the item row shows the run.
- With the arbiter, the server suggests the verdict for a final status (`done` is `verified`, `failed` and `stopped` are `failed`) and the arbiter confirms; with `arbiter: false` the server moves the item itself.
- A `watch` step starts no agent, and the first step cannot be one.
- Leaving a watch step by hand adds a note that the external run may still run; nothing is cancelled by itself.

A **check** shows live values of a runner source next to each item, as columns of the pipeline panel.

- `checks.<check>.source` names an approved runner source. `id` is the id template (`{{item.id}}`, `{{item.slug}}`, `{{pid}}`, `{{ref}}`), `every` paces the poll, `steps` limits where it is active, `columns` (1 to 8) names the shown fields.
- A check only displays: it never moves an item and never tells the arbiter.

![A rollout pipeline with one check: Pods running, Pods pending and Region beside the items](screenshots/pipeline-checks.png)

## Steps without the arbiter

A step with `arbiter: false` (its own flag, or the pipeline's) never waits for a `pipeline_advance` call: on a clean `verified` report the server makes the move itself, so the arbiter spends no turn on the mechanical case. This is what makes per-trial pipelines cheap: launch, wait and collect of a clean item cost zero arbiter turns. It happens only when all of this holds, else the arbiter gets the report:

- the report starts with `VERDICT: verified` and has no `[server gate FAILED ...]` line;
- the report has no `SIGNATURE:` line that names a failure (empty, `none` and `n/a` are fine);
- `on.verified` names another target than the step itself, and the dry run of the move would not escalate, pause or hit a cap (any target works: a step, `done`, `skip` or a watch step with a `REF` line);
- the pipeline is running.

The server logs a `pipeline_advanced` event (with `source: auto`) and shows the move in the panel. A later `pipeline_advance` call of the arbiter for the same item and agent returns `already advanced by the server`. Partial and failed reports, and every unclear case, still go to the arbiter.

A `watch` step with `arbiter: false` needs no report at all: when the watched row reaches a final status, the server moves the item itself; a status that is not final changes nothing, and a dirty case falls back to the arbiter line.

## Script steps

A **script step** (`kind: script`) runs one command for the item instead of an agent. `command` is the argv of the command, one word per entry: Jarvis starts no shell, and a placeholder fills one whole word, so item text never reaches a shell and is never split into words. The command works in the step's `workdir`: `item` (the item's own worktree, or a plain folder of the item's name with no project repo) or `none` (a fresh empty folder that goes when the command ends).

- **Routing.** The exit code goes first: the `on` map of a script step may name exit codes (`'0'` to `'255'`, digit keys), the three verdicts and the fallback word `else`.
  - The key of the exact exit code wins; without one, the printed `VERDICT` line of stdout decides; without one of those, `else`. A key that matches nothing escalates.
  - With no printed verdict, exit 0 is `verified` and any other code is `failed`. The code key comes before the classification, so exit 4 with `on: {'4': skip}` skips even though the classification says `failed`.
- **Line protocol.** The command's stdout ends with the same lines an agent report ends with: `VERDICT: <verified, partial or failed>`, `REPORT: <absolute path>`, `REF: <external id>` and `SIGNATURE: <short failure class>` (`REPORT` and `REF` one word each). The last valid line of each kind wins.
- **Timeout and spawn failure.** The command may work `timeout_s` seconds (the default is `defaults.scriptTimeoutS` of [Settings](#settings)). A timeout kills the whole child tree and the item fails with the signature `script-timeout`; a spawn failure or a killed child (no exit code) fails with `script-error`. Neither carries an exit code, so only the verdict keys, `else` and escalate can route it.
- **Log.** The command's output goes to a log file in the reports folder, one per item and named after its branch, so a same-titled pair writes two logs. The capture keeps at most the last 512 KB of stdout and of stderr, and the file holds a 256 KB tail of the combined text. An escalation of a script step names the log path in its reason, so whoever looks has the evidence.
- **No agent, no arbiter turn.** A script step starts no agent, so no live or spawn cap counts its items, and it needs no arbiter: the server applies the move itself and logs a `pipeline_advanced` event (with `source: auto`).
  - A dirty outcome (an escalation, a pause, a budget line) still wakes the arbiter, through the same system note a dirty watch auto-move uses.
  - `arbiter: true` on a script step is refused at parse time.
- **Lifecycle.** A script step may be the start step. A stop and the pipeline's own end (the goal or an exhausted source) kill the commands of the pipeline; a pause lets them finish.
  - A move that routes an item back into the step while its command runs kills the running command and starts it again.
  - A command in flight across a server restart sends no answer (see [Restart and reset](#restart-and-reset)).
  - A script step closes a fix loop through any of its `on` keys.

## Escalation, caps and budget

An item escalates when its target is `escalate`, when no `on` entry matches the verdict, when attempts are used up and `on_exhausted` is `escalate`, when its collect failed, or when a cap stops it. The item waits, the panel shows `needs you` with the reason, and a chat line appears.

Who answers is the spec's `escalate.to`:

- `arbiter` (default): the arbiter gets an `ESCALATE:` line and answers with `resolve` in `pipeline_advance`. The UI holds no answer buttons, and the resolve endpoint refuses the call.
- `user`: you answer in the Pipelines dialog or the escalation dialog. The arbiter gets no escalation line for the item (budget, cap and pause notices still reach it).
- `both`: both see it; the first answer wins, the late answer is refused with a plain message.

Escalation causes differ: infra-class failures (image missing, egress, DNS, 5xx after retries, OOM eviction) the arbiter can usually resolve itself with a retry, while money-related ones (rate limit, quota, auth or key expiry) only you can decide. `escalate.rules` routes one escalation by the `SIGNATURE` of the failed step report:

```yaml
escalate:
  to: arbiter
  rules:
    - {signature: rate-limit, to: user}
    - {signature: "auth-*", to: user}
    - {signature: "image-missing", to: arbiter}
    - {signature: "oom-*", to: step:build}
```

- The rules are checked top down. The first one whose `signature` matches the report's `SIGNATURE` decides who answers that escalation.
- A match is whole-signature, case-insensitive, with `*` and `?` as wildcards. `to` has the same three meanings as `escalate.to`, or names a step (`to: step:<name>`, an agent or script step of the spec): an auto-heal.
- An escalation without a signature, or whose signature matches no rule, falls back to `escalate.to`. A spec without the whole `escalate` block routes every escalation to the arbiter.
- The route is decided once, when the item escalates, and is kept with the item: a reload that changes the rules does not reroute an escalation that is already open.

An auto-heal answers the step's own escalation server-side: the failed item is rerun into the named step (a resolve in disguise: attempts reset, the item keeps its pool slot and its place in a serial line) and no one is asked. The panel and the status table show how many auto-heals the item has taken. It never becomes an open escalation, so the `open_escalations` cap does not touch it, and the rerun obeys the same caps as any step entry (a cap in the way escalates and pauses instead). A collect failure (`holdDone`) and a cap escalation are never healed. The `same_failure` number is also the heal limit: when one item has been auto-healed that many times for one signature, its next failure of that class escalates like any other and pauses the pipeline with `Paused after N auto-heals of item <id> failed the same way`; only a hand resume lifts that pause, and a hand resolve of the item clears its heal counts.

The answers are the same everywhere: `retry` (the same step), `skip`, `step:<name>`, `resolve done` (with a note) and `rerun`.

- An escalated item holds its pool slot while it waits, so below the pool a retry or step resolve of it takes the slot back instead of demanding a new one. At or above the pool (a pool lowered below the running items) the resolve is deferred, not refused: the escalation is answered as a skip, the slot is released and the resolve waits as a rerun (`pipeline_rerun_queued`) that starts when a slot frees, ahead of the queue and the source. A paused pipeline at the cap refuses the resolve with a resume hint.
- Only a rerun needs a free slot and a goal that is not covered already.

| Rule | Default | Effect |
|---|---|---|
| `escalate.same_failure` | 3 | The same `SIGNATURE` on this many items pauses the pipeline. The same number also caps consecutive auto-heals of one item (`escalate.rules` with `to: step:<name>`): past it the item escalates and the pipeline pauses. |
| `escalate.open_escalations` | 2 | No new item starts while this many items are escalated. An auto-healed item is never escalated, so it never counts here. |
| `max_attempts` and `on_exhausted` | 2, `escalate` | Bound each fix loop. |
| `budget_usd` | none | At 80% a notice. At 100% the pipeline pauses. |
| Live agent cap | `pool` x 10 | A move that needs more step agents escalates and pauses. |
| Spawn cap | `goal.done` x 8; with `all`: 20 per listed item, 400 for an `agent` source | Same. |
| No progress | 6 hours | When items are in flight and none reached `done` in 6 hours, a notice. Nothing pauses. |

The budget counts the spend of step agents and intake agents, not the arbiter. Every turn counts at the computed cost of the tab totals ([CONNECTIONS.md](CONNECTIONS.md#cost)). The pipeline `budget_usd` is its own guard, separate from the per-session budget of the agent harness ([HARNESS.md](HARNESS.md#session-limits)).

## Queue and pause

- The queue holds items added by hand (`@add`) that wait for a free pool slot. It survives a restart; queued items start before any source item, in queue order. `@add` also works while the pipeline is paused: the item waits in the queue and starts on resume.
- **Add next from queue** (the dialog, and `POST /api/pipelines/<pid>/next`) starts the head queue item at once, also while paused. While paused it asks twice: the first click arms the button, the second within 3 seconds starts the item. A budget or cap pause refuses it with the same message the pipeline paused with: resume first.
- **Pause** means no new item starts and a serial queue is held; agents at work keep working. Pause sources: you, a failed spawn, a cap, the budget, a failed intake.
- Every pause note names who or what paused. The panel says `Paused by you`; an agent tool says `Paused by <agent>: <reason>`; an automatic pause starts with `Paused at` (a cap, the budget) or `Paused after` (a failed start, the same failure on several items, a failed intake). The panel and the dialog show the full note.
- **Resume** starts items again.
- A step with `agent.serial: true` works its items one at a time, first in first out, at most one agent at work. An escalated item at a serial step blocks the line until you resolve it. Recommended: `serial: true` with `max_attempts: 1` and `on.partial`/`on.failed` unset or `escalate`, so a failure stops the queue instead of looping.

![A serial review step: one ticket in review, five in line](screenshots/pipeline-queue.png)

## Spec reload

- The spec is a snapshot taken at start, but you never reload by hand: while a pipeline runs or is paused, the server hashes its spec file (and a list source's items file) every few seconds and applies a change at once, logged as `pipeline_reloaded` with `reason: auto`.
- There is no reload button and no `reload` start parameter.
- An invalid, half-written or unreadable file changes nothing: the running snapshot stays and the drift note says why, until the file is valid again.
- A reload is refused while an item sits in a step the file no longer has, or when a step with queued items loses `serial`.
- The pool set in the panel survives a reload; a changed agent, `workdir` or `system_prompt` releases parked step agents.

## Pool and autoscale

- The effective pool is the single number everywhere: `pipeline_status`, the panel and the stepper show it.
- The stepper sets it from 1 to `limits.maxPool`. A bigger pool starts items at once; a smaller one stops nothing (running agents finish, nothing new starts until fewer items than the pool are in flight).
- The value is stored as an event, so it survives a restart and a reload.
- A spec without a `pool` starts with `defaults.pool` of the config.

![The pool line of an autoscaled pipeline: the state chip, Pool: auto, the stepper, the pressed Auto toggle, the limits text](screenshots/pipeline-autoscale.png)

A spec section `pool_autoscale` lets metric collectors scale the pool:

```yaml
pool_autoscale:
  metrics:                                     # 1 to 10 approved metric collectors of the same workspace
    - { name: glm-pool, actionRow: action }    # the named row decides, never the collector's verdict
    - { name: ci-health, actionRow: verdict }  # every entry names its row, by the row id or label
  every: 300              # seconds between scale decisions, at least 60
  min: 1
  max: 8                  # default: limits.maxPool of the config
  on_shrink: 1           # shrink lowers the pool by this many; 0 holds with the shrink reason. Default 1
  on_grow: 1              # grow raises the pool by this many, up to max; 0 keeps it. Default 1
```

- Every `every` seconds the server reads each named collector (read-only). An entry decides by the value of the row the collector prints under its `actionRow` id or label: `grow`, `hold` or `shrink`; the collector's own verdict is never read. Worst wins across the entries.
- `grow` raises the pool by `on_grow`, up to `max`. `hold` keeps it. `shrink` lowers the pool by `on_shrink` (with `on_shrink: 0` it holds, with the shrink reason). A missing or stale collector counts as `warn`.
- Every decision also clamps the pool into `[min, max]`: a pool below `min` rises to `min` at once, one above `max` falls to `max` at once.
- **Override layer.** `pipeline-overrides.json` in the workspace data folder, one entry per spec name: a restart with a new pid keeps the overrides, and two workspaces sharing a spec stay independent.
  - The Pipelines dialog (the MANAGE tab) and the arbiter tool `pipeline_pool` write it; the spec file is never written.
  - Each of `every`, `min`, `max`, `on_shrink`, `on_grow` and the metrics list is overridden key by key over the spec value; the spec value is the default. `revert` clears the whole entry at once and the spec values apply again.
  - A changed `every` reschedules the next tick of a running pipeline at once.
  - Bounds are the spec schema's own: `every` a whole number of seconds from 60 to 86400; `min` and `max` 1 to `limits.maxPool` (an entry whose `min` is above its `max` is refused, also when only one side is overridden and it crosses the other side's effective value); `on_shrink` and `on_grow` whole numbers of 0 or more; the metrics list 1 to 10 entries, each `{name, actionRow}` (one collector may appear twice with two different actionRows, the same pair twice is refused).
- **Trace.** Every tick that does not grow the pool leaves one compact `server.log` line with the pipeline, the decision, the pool and the reason (the entry, the row and its value, or the missing or stale collector, or the growth a status source refused).
  - Every grow posts one chat line with the move, and the first tick of each hold or shrink episode posts one with the reason; a shrink line ends with the pool move, grow-style (hold changes nothing, so it names the reason only). These autoscale pool lines hide behind the VIEW menu's **Pipeline notices** toggle (off by default; the row shows only in a workspace that has pipelines).
  - The first tick of an episode also writes a `pipeline_pool` event (marked `source: auto`) that carries the reason. A tick whose action differs from the episode's last announced one (hold to shrink, shrink to hold) posts its own line and reason event with the new wording. Ticks that repeat the announced action only log, though a repeated shrink still writes its pool event with the reason; growth that ends an episode leaves one log line.
  - Autoscale writes the same `pipeline_pool` event (marked `source: auto`), so the effective value stays the single source of truth.
- An `actionRow` the collector does not print is a broken spec or script: the tick that first finds it pauses the pipeline with the reason (an `ESCALATE` line reaches the arbiter), and a resume after the fix scales again. A row that holds a value other than the three words holds the pool with the reason under the status; a tick with a good value heals it, and the next episode speaks again.
- A manual stepper change suspends autoscale: the control block turns amber and an `Auto` button appears next to the stepper. Clicking Auto hands the pool back; the next tick applies.
- A spec without a `pool_autoscale` section has a plain stepper and no auto affordances.

## Settings

Pipelines are configured by `$DATA/pipelines.json` (global, like `runners.json`), read once at server start; changes need a restart. A missing file is created from `templates/pipelines/pipelines.example.json` with one log line and the defaults. There are no env flags for pipelines.

`$DATA/pipeline-settings.json` holds user settings that apply at once (written by the server, no restart):

- `globalEnabled` maps a spec name to `false` when it is "Disabled everywhere" (the switch in the spec's detail in the Pipelines dialog).
- A spec disabled everywhere cannot be started in any workspace, by the Start button or by the arbiter. Pipelines already running keep running and can still be paused and resumed.
- Only `false` is stored: turning the switch off removes the key.

| Field | Default | Effect |
|---|---|---|
| `version` | required | The config format version. |
| `enabled` | required | `false` turns pipelines off: no pipeline tools, no prompt text for the arbiter, no pipeline panels. |
| `limits.maxPool` | required | Largest pool of a pipeline (spec `pool`, stepper, autoscale `max`). |
| `limits.maxItems` | `500` | Largest item list of a `list` source, inline or in its file. |
| `limits.gitTimeoutMs` | `120000` | Timeout of each git call of the collect and branch steps. |
| `defaults.pool` | `1` | Pool of a spec without a `pool` field. |
| `defaults.scriptTimeoutS` | `600` | Seconds a script step command may work when its step sets no `timeout_s`. After it the command is killed and its item fails. |

A missing or invalid must-have (`version`, `enabled`, `limits.maxPool`) stops the server with a plain message before it listens. An invalid optional setting prints one warning and the default is used.

## HTTP endpoints

Pipeline controls are HTTP routes under `/api/pipelines` (the same Origin check as other POSTs). Panel data still flows through `GET /panels` and SSE `/events`.

| Method and path | Body | Effect |
|---|---|---|
| `GET /api/pipelines?ws=` | | `{specs, pipelines}`: the spec catalog of the workspace (name, valid or first error, steps, source, goal, pool, version, `globalEnabled`) and its running pipelines (pid, name, paused, reason, pool, `poolMax`, `autoscale` range, counts, escalated items with question text). |
| `POST /api/pipelines/start` | `{ws, spec}` | Starts a pipeline from the UI, the same as the arbiter's `pipeline_start`. 409 "<name> is disabled everywhere" for a spec turned off. |
| `PATCH /api/pipelines/settings` | `{name, globalEnabled}` | Stores the "Disabled everywhere" flag of a spec; 204, 400 for a non-boolean, 404 for an unknown spec. |
| `POST /api/pipelines/<pid>/pause` | `{ws, reason?}` | Pauses; the note is `Paused by you` or `Paused by you: <reason>`. |
| `POST /api/pipelines/<pid>/resume` | `{ws}` | Resumes. |
| `POST /api/pipelines/<pid>/pool` | `{ws, value}` or `{ws, auto: true}` | Sets the pool, or hands it back to autoscale after a manual change suspended it. |
| `POST /api/pipelines/<pid>/manage` | `{ws, every (or tickEvery), min, max, onShrink, onGrow, metrics, or revert: true}` | Writes the workspace override entry of the spec this pipeline runs (never the spec file) and answers the stored entry; `{revert: true}` clears it. `pool` and `auto` stay on the `/pool` route: a manage body that carries only them is refused with the reason. |
| `POST /api/pipelines/<pid>/next` | `{ws}` | Starts the head queue item, also while paused. |
| `POST /api/pipelines/<pid>/resolve` | `{ws, item, action: retry\|skip\|step\|done\|rerun, step?, note?}` | Answers an escalated or waiting item from the UI. First answer wins; a stale one is refused. |

## What you see

### Pipeline panel

![A pipeline panel: a needs-you row first, the review line behind it, CI check columns on every row](screenshots/pipeline-panel.png)

- Each pipeline is a collapsible section titled with its id, beside Jobs.
- The summary is count chips: `N needs you` first, then `N running`, `N queued`, `N done` and `paused`; a part with 0 is left out. Every further chip (`N skipped`, `N total`, `goal N`) also renders, and whatever the head row cannot fit by measured width folds into one `+N` chip, with the tooltip holding the full text.
- There is no pool chip: the stepper at the right edge shows the effective number.
- Controls: Pause/Resume, the pool stepper, the amber `Auto` button while a manual value suspends autoscale, and a `Pipelines` button that opens the Pipelines dialog at this pipeline. The header itself folds the section like every panel.
- While autoscale owns the pool the stepper carries the cyan `AUTO` tag beside it; a manual value takes the tag away and puts the amber `Auto` button in its place.
- The queue and the finished items live in the dialog, not the panel; the panel zone draws only the in-flight rows.
- A paused pipeline dims the progress bars of its in-progress items.
- An escalated item keeps its step name in the Step column and shows its reason on the second line of the Title cell. A `Decide` button in its row opens the escalation dialog when its own route is `user` or `both` (`escalate.rules` may route single items differently from `escalate.to`).
- An auto-healed item shows a `healed N` chip beside the attempt: how many times an `escalate.rules` step rule has rerun it.
- Every running row shows its live duration in the Time column: a watched run counts from the run's own start, an agent or script step from when the item entered the step. An ended run keeps its finished stamp; a row waiting in a serial step's line shows its wait as `in line Xm`, counting from when it entered the line.

![A pipeline panel of an autoscaled pool: the cyan AUTO tag beside the stepper](screenshots/pipeline-autoscale-panel.png)

![The same pool after a manual change: the stepper turns amber with the Auto button](screenshots/pipeline-autoscale-manual.png)

### Pipelines dialog

![The Pipelines dialog: the rail with the running pipeline, its amber chip and the catalog, the Needs you block with its five answers, the queue](screenshots/pipelines-dialog.png)

- Opened by the `Pipelines` button of a pipeline panel. A master-detail: the list holds the running pipelines (state chip, an amber "N need you" chip) and, under "Start a pipeline", the spec catalog as plain rows (name, chip, a one-line reason or description).
- An invalid spec sorts after the valid ones: grey, chip "Invalid", a one-line reason that names the file only.
- Specs turned off everywhere sit in the "Disabled everywhere" sublist, grey. A catalog over the cap ends with an "N more not listed" line.
- Clicking a spec shows its "Disabled everywhere" switch, which applies at once.
- The pipeline detail never opens blank: without a chosen pipeline it selects the one with items in flight, else the first running one, else the first startable spec.
- A running pipeline's detail has three top-level tabs, RUNS | MANAGE | SPEC (the choice stays for the open session, a fresh open starts on RUNS).
- The head band holds the title, the state chip and the state action flush right, vertically centered: START on a selected unstarted spec (disabled with its reason while the spec is invalid or turned off everywhere), Pause on a running pipeline, Resume on a paused one, nothing on an ended one. The full pause note shows under the band.
- Every action applies at once: the footer only says so, there is no Save.

### RUNS tab

- The steps are tabs. "All (N)" counts the queue in; each step tab counts its rows; a zero count hides; the current step carries a cyan dot. A click filters the list to that step; "All" resets it. The filter narrows every section, and a queued item sits at no step, so a filter empties the queue.
- "Needs you" holds one block per escalated item: id, title, the reason, the who-decides line ("Waiting for you", "Waiting for you or Jarvis (first answer wins)", or "Waiting for Jarvis (arbiter)" with no buttons) and the answers.
- The items are one scrollable table (Item, Step, Title, Time) with a flat status bar on each row, folded into an accordion of four sections:
  - Running: open by default, holds the Add next from queue control, armed "Confirm?" while paused.
  - Queued: collapsed, its first six rows, an "and M more" line and Show all.
  - Skipped and Done: each collapsed, the finished rows grouped by state, never merged. The panel payload carries the full finished list, so every section shows all of its rows, no truncation.
  - The Time column counts like the panel's: a watched run from its own start, an agent or script step from the step's start; a queued row shows a dash.
- The five answers of an escalated item are one row of equal buttons with hover tooltips instead of printed hints: Retry, Skip, Move to a step (an inline picker; Cancel or a scoped Escape restores the answers), Mark done (asks for a note), Rerun.

![The RUNS tab with its Skipped and Done sections unfolded under the running rows](screenshots/pipelines-runs-finished.png)

### MANAGE tab

- The pool line ("Pool: auto" or "Pool: manual") with the stepper, which is the single carrier of the pool number, the Auto toggle of a spec with `pool_autoscale` (pressed while autoscale owns the pool) and the limits text. The pool line holds no state button; Pause/Resume lives in the head band.
- A spec with `pool_autoscale` also shows the "Pool autoscale" section in the Metric collectors Settings formation: the title and its caption ("Workspace overrides of the spec's pool_autoscale values; a shrink steps the pool down, 0 holds it.") in a left column, one label-left field row right.
  - `every` is the 84 px seconds box with the muted unit "s" inside and the preset chips 60 / 120 / 300 / 900; min and max are the same box without unit or chips; on shrink ("drop per shrink tick") and on grow ("rise per grow tick") are compact steppers.
  - Nothing leaves the page as you type: every edit stages into one batch, and the footer answers with "N fields staged". A bad value is refused with the bound named and nothing is staged.
  - A row whose value differs from the spec keeps an amber tint. While the edit is staged the hint names both sides ("2 staged, 1 until Confirm": the staged step and the one in force until Confirm); once the override is stored it names the spec value. There is no hold row; the caption carries the rule.
- Below it the metric targets: the effective list as compact rows (collector, action row id, a live value chip, a remove x) in their own box, then "+ Add target" as its own quiet row below the box. It unfolds the installed collectors of this workspace, each expanding to its live rows (id, label, value, state).
  - A collector this workspace does not show is not offered; a row that is already a target is not; a target whose collector prints no matching row says so loudly.
- The overrides footer: "N fields staged" with **Confirm** (applies the whole batch, a staged pool number rides the pool route inside it) and **Revert** (drops the batch) while edits wait; with nothing staged it counts the overridden fields and its **Revert to spec** clears the whole stored entry.
- A manual pool above the autoscale max shows the amber strip "Pool N sits above autoscale max M". What to do about it stays with you: the stepper, the Auto button, the next tick.

![The MANAGE tab with a staged batch: the amber staged row, the footer's "1 field staged" with Confirm and Revert, the over-ceiling strip above](screenshots/pipelines-manage-staged.png)

- A pipeline that has ended shows only "The pipeline has ended. Start it again from the list."

### SPEC tab

- Read-only: one block per flow step in the order the spec walks from start (name, kind, every `on` target, the exhausted route, the checks), then the `pool_autoscale` config with the effective values.
- Every field the workspace entry changes carries an "overridden" marker that names the spec value. No inputs anywhere on this tab.

![The SPEC tab: the flow steps with a script step's exit-code routes, the autoscale config with its two overridden markers](screenshots/pipelines-spec-tab.png)

### Escalation dialog

- Opened by the Decide button of an escalated item in the panel. Title "<item> needs you", the pipeline and step, the question, the who-decides line, and the same five answers as the RUNS tab (one row, hover tooltips).
- After it closes the focus goes back to the row's Decide, or the section header when the answer removed the row.

### Chat

- The server posts only what needs you: one `ESCALATE:` line per escalated item (unless its route is `user`), the 80% budget notice, a server-started pause, and the counts when the pipeline ends.
- Plain moves post nothing; `pipeline_status` gives the table.
- Screenshots: [pipeline panel](screenshots/pipeline-panel.png), [serial step queue](screenshots/pipeline-queue.png), [checks](screenshots/pipeline-checks.png).

## Restart and reset

- The event log is the source of truth. A server restart rebuilds each pipeline from its events: items, attempts, verdict history, spend, status, the queue and the pool set in the panel.
- A step agent cut off by a restart sends no report. After the restart the arbiter gets one note per such item with the call `pipeline_advance(..., retry: true, agent: ...)`. The retry uses no attempt.
- A command of a script step in flight across the restart sends no answer either. After the restart the arbiter gets one note per such item with the call `pipeline_advance(..., verdict: "failed", signature: "script-error")`.
- A serial step keeps its queue and its block; a watch step whose status turned final during the restart gets its suggestion again. After a context reset of the arbiter, the seed carries one line per live pipeline with its counts and `pipeline_status`.

## Known limits

- `jarvis pipeline-check` does not read runner source or metric collector approvals. It warns about each `watch` step and check; `pipeline_start` does the real check.
- The budget counts only step agents and intake agents; the arbiter's own spend is not in it. The collect step needs a git identity (`user.name`, `user.email`) in the project repo: without it the item escalates; set them and answer with `retry`.
- Autoscale reads only the verdicts of the collectors the section names; a feedback loop (pool size moves the metrics that drive it) is dampened by the slow `every` and the small `on_grow`/`on_shrink` steps, not guaranteed away.
