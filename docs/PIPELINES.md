# Pipelines

A pipeline sends items through a graph of agent steps without you in the loop. A spec file in your notes folder says where items come from, what the steps are and how a failed step is routed. Jarvis starts one agent per item and step, and you answer only when an item escalates.

This page is the reference. `templates/pipelines/SKILL.md` repeats the schema for the agent that writes a spec: change both together.

## Contents

- [Concept](#concept)
- [Spec fields](#spec-fields)
- [Where specs live](#where-specs-live)
- [Start and arbiter tools](#start-and-arbiter-tools)
- [Check a spec](#check-a-spec)
- [Branches and worktrees](#branches-and-worktrees)
- [Agent reuse](#agent-reuse)
- [Serial step and queue](#serial-step-and-queue)
- [Auto-advance](#auto-advance)
- [Watch steps](#watch-steps)
- [Checks](#checks)
- [Escalation, caps and budget](#escalation-caps-and-budget)
- [What you see](#what-you-see)
- [Controls in the panel](#controls-in-the-panel)
- [Restart and reset](#restart-and-reset)
- [Settings](#settings)
- [Write your own pipeline](#write-your-own-pipeline)
- [Known limits](#known-limits)

## Concept

- An **item** has an `id` and a `title`. It may have a `link` and a `payload` (free text).
- A **source** makes items. Kinds: `list` (fixed items, inline or from a file), `agent` (an intake agent fetches the next item) and `counter` (numbered items, never ends).
- A **step** is `agent` (Jarvis starts an agent for the item) or `watch` (the item waits on the external status of one id, see [Watch steps](#watch-steps)).
- A step agent ends with a verdict: `verified`, `partial` or `failed`. The arbiter (the Jarvis agent of the workspace) reads the report and calls `pipeline_advance` with that verdict.
- The `on` map of the step turns the verdict into a target: a step name or a terminal. A step may point back to an earlier step: that is a fix loop.
- Terminals: `done` (counts toward the goal), `skip` (the item ends and does not count) and `escalate` (the item waits for you).
- The **pool** is how many items are in flight at once. The **goal** is how many must reach `done`, or `all`.
- Jarvis checks every move against the spec. The arbiter supplies only the verdict and the values it read from the report.

## Spec fields

A spec is one YAML file. Every key not in this table is an error.

| Field | Type, default | Meaning and limits |
|---|---|---|
| `pipeline` | required | Name, `[a-z0-9-]`, 1 to 40 chars. |
| `version` | `1` | Spec format version, a positive integer; missing reads as 1. Jarvis is at `1`. A newer version is refused (update Jarvis); an older one it still reads starts with a warning that lists the changes since it. Jarvis never rewrites your file: migrate by hand with [FORMAT-CHANGES.md](FORMAT-CHANGES.md). A run keeps the version it started with; an older one shows as a `spec vN` chip in its panel. Adding an optional field (as `checks` was) is not a bump. |
| `description` | optional | At most 200 chars. `pipeline_list` shows it. |
| `source` | required | One of three kinds, chosen by `source.kind`. |
| `source.kind` | required | `list`, `agent` or `counter`. |
| `source.items` | `list` | Inline items, at most 500. Give `items` or `file`, not both. |
| `source.items[].id` | required | Unique in the list, at most 200 chars. |
| `source.items[].title` | required | At most 200 chars. |
| `source.items[].link` | optional | At most 2000 chars. The panel shows it as a link only when it is an http(s) URL of at most 500 chars with no space or control character. |
| `source.items[].payload` | optional | Free text, at most 4000 chars. |
| `source.file` | `list` | Absolute path of a file with one JSON object per line (`id`, `title`, optional `link`, `payload`), at most 8 MB. Read at start and again on `reload` (an edit of this file counts as a change, so `pipeline_start {reload: true}` takes it). Items are tracked by id, not by position: a reload starts every id not started before exactly once, wherever the line sits (an appended or re-added id included); a started, done or skipped id never starts again, so re-add a skipped item under a new id. A renamed id is a new item and runs again; the old id keeps its state and counts in the total. A line that is no valid JSON or no valid item is an error that names the file and the line. |
| `source.agent` | `agent`, optional | The intake agent: `name` (at most 60 chars, default `intake`), `model` (`haiku`, `sonnet`, `opus`), `effort` (`low`, `medium`, `high`, `xhigh`, `max`). |
| `source.prompt` | `agent`, required | How to fetch the next item, at most 8000 chars. `{{seen}}` is the list of taken ids, `{{goal}}` the goal. |
| `source.title` | `counter`, optional | Title of each item. `{{n}}` is its number. Default `<pid> {{n}}`. The item id is `<pid>-<n>`, where `<pid>` is the id of the pipeline: a second start of `cnt` is `cnt-2` and its items are `cnt-2-1`, `cnt-2-2`. |
| `goal` | required | Holds `done`. |
| `goal.done` | required | A number of at least 1, or `all` (the source ends and no item is in progress). A `counter` source needs a number. |
| `pool` | required | Items in flight, 1 to 50 (`JARVIS_PIPELINE_MAX_POOL`). The pool stepper in the panel overrides it for a running pipeline; see [Controls in the panel](#controls-in-the-panel). |
| `branch` | `hatari/{{item.slug}}` | Work branch of each item. Must start with `hatari/`, contain `{{item.slug}}` and use only a-z 0-9 / _ . - besides it. |
| `base` | `main` | The branch the work starts from and the collect step excludes. |
| `reports_dir` | optional | Absolute path (a-z A-Z 0-9 _ . / -, no `..`) for step reports. Default: a folder Jarvis makes for the pipeline. |
| `budget_usd` | optional | Number of at least 0. See [Escalation, caps and budget](#escalation-caps-and-budget). |
| `auto_advance` | `false` | `true`: the server moves an item itself when its step agent ends with a clean `verified` report, and the arbiter gets no message. See [Auto-advance](#auto-advance). |
| `escalate.same_failure` | 3 | The same failure signature on this many items pauses the pipeline. A signature that names no failure (empty, `none`, `none:none`, `n/a`) is ignored. |
| `escalate.open_escalations` | 2 | No new item starts while this many items wait for you. |
| `start` | required | Name of the first step. It must be an agent step. |
| `steps` | required | Map of step name to step, at most 30. A name is `[a-z0-9][a-z0-9_-]`, at most 40 chars, and not `done`, `skip` or `escalate`. |
| `steps.<step>.kind` | `agent` | `agent` or `watch`. |
| `steps.<step>.agent` | optional | `name`, `model`, `effort` as for the intake agent. Default name: the step name. |
| `steps.<step>.agent.reuse` | optional | `true` or `{items, tokens, usd}`: the agent waits for the next item of this step instead of stopping. Defaults: `items` 5, `tokens` 80000, `usd` no limit. See [Agent reuse](#agent-reuse). |
| `steps.<step>.agent.serial` | optional | `true`: the step works its items one at a time, first in first out, with at most one agent at work. See [Serial step and queue](#serial-step-and-queue). A non-boolean value is an error. |
| `steps.<step>.prompt` | `agent` step, required | At most 8000 chars. |
| `steps.<step>.system_prompt` | `agent` step, optional | At most 8000 chars. Static text appended to the system prompt of the step agent (after a blank line), so `prompt` can shrink to the per-item data. Placeholders work only in `prompt`: a `{{name}}` in `system_prompt` is a spec error (other `{{` text such as `${{ secrets.X }}` is plain text). A `watch` step has none. The agent detail shows it in a collapsed `Step system prompt` block. |
| `steps.<step>.workdir` | `item` | `item`: the worktree of the item on its branch. `none`: an empty folder. |
| `steps.<step>.status_source` | `watch` step, required | Name of a runner source. A `watch` step has no `prompt` or `agent`. An `agent` step has no `status_source`. |
| `steps.<step>.on` | optional | Map from a verdict (`verified`, `partial`, `failed`) to a target. A missing verdict escalates. |
| `steps.<step>.max_attempts` | 2 | 1 to 20: how many times an item may enter this step. |
| `steps.<step>.on_exhausted` | `escalate` | Where the item goes when the attempts are used up: `escalate`, `skip` or a step. Not `done`: an item that ran out of attempts is not finished. Only the arbiter finishes one by hand, with `resolve: "done"`. |
| `checks` | optional | Map of check name to check, at most 5. A name is `[a-z0-9-]`, 1 to 40 chars. See [Checks](#checks). |
| `checks.<check>.source` | required | Name of a runner source that is approved and enabled for the workspace that starts the pipeline. Only a name, never a command line. |
| `checks.<check>.id` | required | The id the runner source is asked for. Placeholders: `{{item.id}}`, `{{item.slug}}`, `{{pid}}`, `{{ref}}`. The result must pass the `idPattern` of the runner source. |
| `checks.<check>.every` | optional | `15s` to `1h`, at least the poll interval of the runner source. The check's rows are polled at most this often: the interval of a row is the larger of the runner source's `pollS` and this value (without `every`, `pollS`). |
| `checks.<check>.steps` | all steps | The check is active while an item is in one of these steps. |
| `checks.<check>.columns` | required | 1 to 8 columns of the pipeline panel. |
| `checks.<check>.columns[].key` | required | `[a-z][a-z0-9_]`, at most 24 chars, unique in the check. |
| `checks.<check>.columns[].label` | required | Column header, at most 24 chars. |
| `checks.<check>.columns[].field` | required | `state`, `detail`, `step`, `progress`, `costUsd` or `fields.<key>`. |

Prompt placeholders, filled from the item and its history: `{{item.id}}`, `{{item.title}}`, `{{item.link}}`, `{{item.payload}}` (these four are quoted, because item text is untrusted), `{{item.slug}}`, `{{attempt}}`, `{{max}}`, `{{branch}}`, `{{base}}`, `{{reports_dir}}`, `{{rerun}}` (times the arbiter started the item again after skip or done, 0 at first), `{{prev_refs}}` (refs of those earlier attempts, comma list or `none`), `{{last_report}}`, `{{ref}}` and `{{history}}`. An unknown placeholder stays as written.

A step agent ends its report with lines the arbiter copies into the next move: `REPORT: <absolute path>`, `REF: <external id>`, `SIGNATURE: <short failure class>`. An intake agent ends with `ITEM: <id> | <title> | <link>` and the item text, or `NO MORE ITEMS`. Jarvis never parses these lines itself.

Validation errors read `<file>:<line>:<col>: <key path>: <message>`, for example `spec.yaml:10:10: steps.a.on.verified: unknown target "nowhere"`. Examples: a `branch` that does not start with `hatari/`, `done: all` with a counter source, a target that names no step, a `watch` step as `start`, `on_exhausted: done`, a list source with both `items` and `file`.

## Where specs live

Specs live in `<notes>/pipelines/<name>.yaml`. `<notes>` is the notes folder of the workspace (tab menu). The file name is the name you start by: `[a-z0-9-]`, at most 40 chars. A link that leads out of the notes folder is refused.

`templates/pipelines/` holds examples. Copy one to `<notes>/pipelines/<name>.yaml`, edit the prompts and start it. Never edit the example in place.

| Template | Shows |
|---|---|
| `tickets.yaml` | An `agent` source (an intake agent reads a tracker), a plan, code, review and test chain, and fix loops back to `code`. |
| `module-migration.yaml` | A `list` source, `done: all`, and a `watch` step on a CI runner source. |
| `benchmark-loop.yaml` | A `counter` source with a numeric goal, a pool of 8, a launch step and a `watch` step on a benchmark runner source. |

`templates/pipelines/SKILL.md` is the instruction file for the agent that writes a spec. When you ask Jarvis for a pipeline, it passes that path to a builder agent. The builder writes the file, runs `jarvis pipeline-check` and never starts it.

Without a notes folder, start a spec by absolute path to a `.yaml` file. The file must be a plain file (no symlink) of at most 64 KB.

## Start and arbiter tools

Ask Jarvis "start pipeline `<name>`". Jarvis calls `pipeline_start`. Only the arbiter has the pipeline tools; no other agent does.

| Tool | Arguments | What it does and refuses |
|---|---|---|
| `pipeline_start` | `spec` (name or absolute `.yaml` path) | Reads the file, checks it, copies it as a snapshot, creates the integration branch, starts the pool. The result is a progress line. Refuses an invalid spec, a missing `base` branch and a `watch` step whose runner source is not usable (see [Watch steps](#watch-steps)). A second start of the same name gets the id `<name>-2`. Warns when another workspace with the same notes folder already runs a pipeline of that name. |
| `pipeline_start` | `pid`, `resume: true` | Resumes a paused pipeline. Refuses one that is not paused. The Resume button of the panel does the same without the arbiter. |
| `pipeline_start` | `pid`, `reload: true` | Replaces the snapshot with the file as it is now. Later edits of the file change nothing until a reload. Refused when the pipeline name changed, the pipeline is done or stopped, an item sits in a step the file no longer has, or a step that holds items changes between `agent` and `watch`. |
| `pipeline_list` | none | Lists the specs of the notes folder: name, valid or its first error, steps, source, goal, pool, description and where each runs. Starts nothing. |
| `pipeline_advance` | `pipeline`, `item`, `verdict`, `agent`, optional `report`, `ref`, `signature` | Moves an item after its agent reported. `agent` is required while the item has an agent. Refuses a verdict the step does not know, a finished item and a full pool. The error lists the moves the step allows. |
| `pipeline_advance` | `resolve`: `retry`, `skip` or `step:<name>` | Answers an escalated item, or reruns a skipped one (`retry` or `step:<name>`, only while the pipeline runs; with no free pool slot it waits before the queued items and starts when a slot frees; a paused pipeline refuses it, resume first; `retry` at a serial step lands at the head of that step's line; a waiting rerun that cannot start, for example because a reload removed its step, is dropped with an `ESCALATE:` line). The attempts of the item reset. |
| `pipeline_advance` | `item`, `resolve: "retry"` or `"step:<name>"`, `rerun: true` | Runs a done item again, only while the pipeline runs: `rerun: true` is required (a guard against rerunning finished work by accident). The done count drops by 1. Pool, goal and cap checks are those of a skipped rerun: refused when the goal is covered, and with a full pool it waits before the queued items. The item ref moves to its previous refs (last 10): the prompt gets `{{rerun}}` (count, 0 on the first time) and `{{prev_refs}}` (comma list or `none`), and a later move that reports one of them is refused, so the new attempt must report a new id. Every rerun of a skipped item records the same. The status shows `rerun N` in the state cell and `prev: <refs>` in the link cell. |
| `pipeline_advance` | any move with `ref`, optional `ref_reuse: true` | A ref that another item of the same pipeline holds or held is refused unless `ref_reuse: true`. |
| `pipeline_advance` | `item`, `resolve: "done"`, `note`, optional `collect: false` | Finishes an escalated or skipped item by hand, without a step agent, also while the pipeline is paused: for work that is already done. `note` (why) is required and the status shows it as `by hand: <note>`. No pool slot is needed. The item branch is collected onto the integration branch as for any done item; a failed collect refuses the call and the item stays as it was. `collect: false` skips the collect, for an item whose result is not in git. Refused when it would reach a numeric goal while other items are in progress (the pipeline would end and stop their agents): wait for them to finish, or skip. With nothing else in progress a done item can reach the goal and end the pipeline. |
| `pipeline_advance` | `item`, `resolve: "skip"`, optional `note` | Removes an item that waits and never started, while the pipeline runs or is paused: an `@add` item still in the queue (it leaves the queue and never starts), a waiting rerun (dropped, the item stays as it was: skipped or done) or an item in line at a serial step with no agent yet (it is skipped and the next in line gets the agent). An id that is nowhere is refused with the list of waiting ids. Unstarted items of a `list` source belong to the spec file: edit it and `reload`. |
| `pipeline_advance` | `retry: true`, `agent` | Runs the step again with a new agent and uses no attempt. For an agent cut off by a restart. |
| `pipeline_advance` | `item: "@source"`, `verdict`, `new_item` or `exhausted: true`, `agent` | Routes the report of the intake agent of an `agent` source. `verified` with `new_item` adds the item. `verified` with `exhausted` says no items are left. `partial` drops the fetch and another starts. `failed` pauses the pipeline. A repeated item id is refused. |
| `pipeline_advance` | `item: "@add"`, `new_item`, optional `position` | Adds a new item by hand to a running pipeline of any source. It starts at once when the pool has room, else it waits in a queue that survives a restart. Queued items start before any source's next item, in queue order, when a slot frees (an `agent` source keeps one slot free for its intake agent). `position`: `end` (default), `front` or `0` (next in line), or an index; past the end counts as `end`. Refused: a duplicate id (in the run or the queue), the id of an unstarted item of a `list` source (it starts by itself), a missing or invalid `new_item`, a negative or non-integer `position`, a pipeline that is not running. The status line shows `queued N`. A queued item the goal already covers is dropped without a trace when the pipeline ends. A `list` source skips a queued id, so a `reload` never starts it twice; a `counter` source skips taken ids, so its numbers may jump. |
| `pipeline_status` | optional `pid` | The status table of one pipeline or of all pipelines of the workspace (the only place the table appears in the chat). Adds a line when the spec file changed since start. Under the table of a running or paused pipeline, a `waiting, in start order:` block lists everything that waits, numbered, at most 25 lines: `rerun <id> (<resolve>)`, `queued <id> (@add)`, `in line for step <step>: <id>` and `source: <id>` (the unstarted items of a `list` source). A paused pipeline then says `resume would start: <id> (step <step>), ...; N new agents` or `resume would start: nothing`; a running one says `next to start now: ...` when the server has something to start. This is the preview of a resume: nothing starts. A parked agent may take an item instead of a new agent. |
| `pipeline_stop` | `pid`, optional `pause: true` | Stops the pipeline and its step agents. With `pause`, only no new item starts; the Pause button of the panel does the same without the arbiter. |

When an agent bound to an item reports, the server adds a `[pipeline <id>]` line to the report with the exact `pipeline_advance` call. The arbiter makes that call in the same turn and does not ask you. A report whose agent ended with an error or a stop gets the note to use verdict `failed`.

The arbiter writes to you only on an `ESCALATE:` line and in the final summary. After a `pipeline_advance` call it writes no text at all: the pipeline panel shows the state. The arbiter never runs `git merge`, never pushes and never deletes a pipeline branch.

## Check a spec

```
jarvis pipeline-check <file|name> [--notes <dir>]
```

- `<file>` is a path. `<name>` is a spec name, read from `<dir>/pipelines/<name>.yaml` with `--notes <dir>`.
- It needs no server and no API. It uses the same parser as `pipeline_start`.
- Exit 0: valid. The first line is `OK <pipeline>: <n> steps, source <kind>, goal <goal>, pool <n>`, followed by `warning:` lines. Exit 1: invalid, one `<file>:<line>:<col>: <key path>: <message>` per error. Exit 2: wrong usage.
- Warnings do not fail the check: an `agent` source prompt without `{{seen}}`, a step that is not reachable from `start`, a fix loop in which every step allows more than 2 attempts, text that looks like a secret, each `watch` step, a `reuse` step with `workdir: item` (the agent can only be reused within one item), and a `reuse` step named like a review (a reviewer loses its fresh eyes).

## Branches and worktrees

This applies when the workspace project is a git repo. Without one, steps run as any agent does: no item worktree and no collect step.

- `pipeline_start` creates the integration branch `hatari/<pid>-fixes` from `base`. An existing one is kept as it is, and the start warns when it already has commits not in `base`.
- Each item gets one worktree and one branch, from the `branch` template: `hatari/<topic>`, where the topic comes from the item title (else its id). A name that clashes with a branch of the project or of another pipeline gets `-2`, `-3`. There is no date suffix, and the branch is never `jarvis/<id>`.
- The worktree is made at the first step with `workdir: item`. The step agents of that item use it one after another. A step with `workdir: none` gets an empty folder instead.
- When a move would reach `done`, Jarvis **collects** the item: it cherry-picks the commits of the item branch that the integration branch lacks, in a throwaway worktree, and then moves `hatari/<pid>-fixes`. Commits already in `base` are never copied.
- A conflict, a merge commit on the item branch, an integration branch checked out in a worktree, or a missing git identity aborts the pick. Nothing changes, and the item escalates with the git message. Answer with `resolve`.
- The item worktree is removed at `done` or `skip` when it is clean. A dirty one stays, and the move reply says why. The branch always stays. An escalated item and a stopped pipeline keep their worktrees.
- Git calls run with hooks and signing off and with a timeout (`JARVIS_GIT_TIMEOUT_MS`).
- Jarvis never runs `git merge`, never makes a merge commit, never pushes, never touches `base` and never deletes a branch. You review `hatari/<pid>-fixes` and merge it yourself.

## Agent reuse

A step agent normally starts for one item and stops at its report. A step with `agent.reuse` keeps the agent instead, so the next item at that step needs no new session and no new context build-up.

```yaml
steps:
  summarize:
    agent: {name: summarizer, reuse: {items: 5, tokens: 80000, usd: 2}}
    workdir: none
```

- **Parking.** When the step ends, the server does not stop the agent. It parks it in the pool of that step if the agent is idle, the step has `reuse`, the move does not go to `escalate`, and no limit is hit: `items` items served, `tokens` of context, and `usd` of spend if set. A `failed` verdict also parks, unless it leads to `escalate`. The pool of a step holds at most `pool` agents, and parked agents count toward the cap of live agents.
- **Stopped or deleted.** A parked agent that the user stops or deletes leaves the pool at once (reason `rotated`) and holds no slot.
- **Taking.** An item that enters the step takes a parked agent of the same model, effort and `system_prompt` (an agent with the text does not serve a step without it, nor the reverse) that is idle. The server sends it a message that says a new item starts, the previous item is closed and its files are not to be read or changed, which folder is the working directory for repository changes (paths and scripts named in the task or system prompt stay allowed, including where they write their output), followed by the step prompt (never the `system_prompt`: the agent has it from its start). Such an agent is not a new start: it does not count toward the cap on started agents, and an item that a parked agent can take is held back by neither the cap on started agents nor the cap on live agents. One parked agent takes one item: a second new item in the same refill needs a new agent and meets the caps. If the message to the parked agent fails, the new agent must pass the caps too.
- **Rotation.** A parked agent that reached a limit is stopped instead, and the log gets `pipeline_agent_released` with reason `rotated`.
- **Fresh agent.** A retry (`retry: true` after a restart, `resolve`) and a step that runs again right after it failed (`failed -> same step`) always get a new agent: the agent that failed is stopped and the pool is not used.
- **Cross-item reuse needs `workdir: none`.** The worktree of an item goes when the item ends. With `workdir: item` a parked agent only takes back the same item (a loop such as code, review, code again) and is released when the item reaches `done` or `skip`.
- **Cost.** An agent serves several items, so each move books only the spend since the agent's last booking.
- **Alerts.** The generic context and cost alerts stay quiet for an agent that is parked or works a later item, because the limits above bound it. An agent on its first item gets them as any agent does. The count is items, not steps: in a `workdir: item` loop (code, review, code again) the agent returns to the same item, which is still its first, so the alerts fire.
- **Ends.** Parked agents are stopped when the pipeline ends or the user stops it, and when a reload changes the step's agent, workdir or `system_prompt` or removes `reuse`. A pause keeps them. An agent that ends its step after such a reload (a changed model, effort or `system_prompt`) is released with reason `reload` instead of parked. A reload that changes only `prompt` keeps parked agents.
- **Restart.** The pool is rebuilt from the events. An idle parked agent stays parked. An agent that was working on an item is cut off, and the retry starts a new one.
- The arbiter never sends a message to a parked agent: the server owns it, and `send_to_agent` refuses it. The panels need no change.

Do not use `reuse` on a review step: a reviewer that kept the context of earlier items loses its fresh eyes.

## Serial step and queue

A step with `agent.serial: true` is a queue. Its items are worked one at a time, in the order they entered the step, and at most one agent is at work on the step. Use it for work that must not run in parallel, such as a step that writes to one shared place.

```yaml
steps:
  publish:
    agent: {name: publisher, serial: true, reuse: true}
    workdir: none
    max_attempts: 1
    prompt: say what to publish for {{item.id}}
    on: {verified: done}
```

- **Order.** An item that enters a serial step gets no agent yet: it waits in line. Each entry into a step takes the next number of a counter, and the item with the lowest number goes first. A move inside the step (a retry verdict, `resolve: retry`, `retry: true`) keeps the place. An item that leaves the step and comes back goes behind the items that waited.
- **Dispatch.** After every move, resume, reload and start, the server gives the head of the line an agent when the step has no agent at work and nothing blocks it. A parked agent of the step takes the item when one fits (see [Agent reuse](#agent-reuse)); otherwise a new agent starts. The log records it as `pipeline_dispatched`. Dispatch uses no attempt.
- **Blocking.** An escalated item that is still at the step blocks it, whatever the cause: the step's own failure, a collect failure after its verified, a cap hit on a move out of or back into the step, or an exhausted next step. The items behind it wait, with the panel label `In line for <step> (blocked by <id>)`. An item at a watch step or at any later step blocks nothing. Resolve the item and the next one starts in the same call: `skip` or `step:<other>` frees the place; `retry` or `step:<this step>` puts the item back at the head of the line, and it gets an agent in the same call.
- **Recommended configuration.** `serial: true` with `max_attempts: 1`, `workdir: none` and `reuse`, and `on.partial` and `on.failed` unset or `escalate`. A failed item then stops the queue at once, instead of running again behind the same problem, and the next item waits for your answer. Reuse across items needs `workdir: none`.
- **More attempts.** With `max_attempts` above 1 a verdict back to the same step starts a fresh agent for the failed item at the head of the line. The old agent stops and is not parked, and the other items stay in line. The fresh agent has no memory of the failure: `{{last_report}}` and `{{history}}` give it the failed attempt's context, and give the same context to the agent that starts after you resolve an escalated item.
- **Pool.** `pool` counts the items in flight at all steps, not the agents at work, so the queue is shorter when items sit at other steps. An escalated item at a serial step still holds its slot, so no new item is added behind a blocked line, and a numeric `goal` cannot deadlock on it.
- **Paused.** A paused pipeline (by you, a cap, a failed start or the budget) holds its queue: nothing is dispatched and the original pause note stays. `resume` dispatches. If a cap is hit or the start fails at dispatch, the pipeline pauses with that note and one `ESCALATE:` line.
- **`retry: true` on an item in line** hands the head of the line an agent, or answers `<id> is queued at <step> (blocked by <id>)`. It uses no attempt. A verdict on an item in line is refused: no agent has worked on it.
- **Restart.** The queue and the block are rebuilt from the events. The server starts nothing at boot. A running queue with no agent gets one note: `step S: N items queued and no agent working; call pipeline_advance(pipeline: "P", item: "<head>", retry: true)`. A blocked or paused queue gets none.
- **Reload.** A reload that removes `serial` from a step with items in line is refused (`cannot reload: step S has N queued items and the file removes serial`). Adding `serial` keeps the items that work; new entries queue and nothing is dispatched while the step has an agent at work.
- **Panel and status.** The panel row of an item in line reads `In line for <step>` in amber with no agent, and the status table says `in line` or `in line (blocked by <id>)`. Such an item does not count as retrying.

![Pipeline ultimate with a serial step: the first item is in work with its agent, the two items behind it are in line (amber)](screenshots/pipeline-queue.png)

## Auto-advance

With `auto_advance: true` the server calls the same move as `pipeline_advance` with verdict `verified`, so the arbiter spends no turn on the mechanical case. It happens only when all of this holds, else the arbiter gets the report as before:

- the report starts with `VERDICT: verified`, is not `TRUNCATED` and has no `[server gate FAILED ...]` line;
- the report has no `SIGNATURE:` line that names a failure (empty, `none` and `n/a` are fine);
- the step is an agent step, `on.verified` names another agent step, and the dry run of the move (with its cost) would not escalate, pause or hit a cap. A move to `done` or `skip` (the last step) and a move to a watch step (it needs the `REF` the arbiter names) are left to the arbiter;
- the pipeline is running.

The server passes the `REPORT:` and `REF:` lines of the report on, logs a `pipeline_auto_advanced` event after the `pipeline_moved` event, and shows the move in the panel. When the move itself causes something the arbiter must know (an escalation or pause of another item, for example a refill that could not start its agent), the report still goes to the arbiter with that text added. The arbiter never gets the clean reports, so it must not wait for them. A later `pipeline_advance` call from the arbiter for the same item and agent returns `ok: ... already advanced by the server` and changes nothing, also after a restart. Partial, failed and escalated items still go to the arbiter.

## Watch steps

A `watch` step makes an item wait on an external status, for example a CI run or a benchmark. It starts no agent.

1. The step before it tells its agent to end the report with `REF: <external id>`. The id must be one the runner source accepts.
2. The arbiter passes `ref` in the `pipeline_advance` call that enters the watch step. The item row then gets a watched sub-row for that id.
3. When the runner source reports a final status, the server tells the arbiter with the exact call to confirm. A `done` status suggests `verified`. A `failed` or `stopped` status suggests `failed`. A status that is not final changes nothing.
4. The arbiter checks and confirms with `pipeline_advance` and the same `ref`. A `ref` of another id is refused. Nothing advances by itself.

When an item leaves a watch step by hand (`resolve: skip` or `done` on an item escalated there, or on a skipped one, or a rerun) and its runner source has a `cancel` command, the `pipeline_advance` reply adds `external run <ref> may still run: cancel_runner(...)`. Nothing is cancelled by itself: the arbiter calls `cancel_runner` (it addresses a runner by its `runnerId`) only when the user asks or a rule says so (see [RUNNERS.md](RUNNERS.md)).

`pipeline_start` refuses a spec whose `status_source` is not approved and enabled for the workspace that starts it. Approval is the same as for any runner source: see [RUNNERS.md](RUNNERS.md#approval). Give the `failed` verdict a step that looks at the cause, and bound the loop with `max_attempts`. The first step cannot be a `watch` step.

## Checks

A check shows live values of a runner source next to each item, as columns of the pipeline panel. Use it for what you would otherwise look up by hand: the pods of a deployment, the state of a deploy, a queue length. A check only displays. It never moves an item and never tells the arbiter.

```yaml
checks:
  pods:
    source: k8s-pods          # an approved runner source
    id: "{{item.id}}"         # what the runner source is asked for, one id per item
    steps: [deploy, verify]   # optional, default: every step
    columns:
      - {key: ready, label: Pods ready, field: fields.ready}
      - {key: state, label: Cluster, field: state}
  deploy:
    source: deploy-status
    id: "{{ref}}"             # the external id of the item; the check starts once the item has one
    columns:
      - {key: prog, label: Rollout, field: progress}
```

- **One row per item and check.** While an item is in a step the check covers (an escalated item keeps its checks), Jarvis polls the runner source for the rendered id every `every` seconds, or with the runner source's own interval without `every`. The same id can be a check of several items. The check goes on polling when the state is final, because a state may change back.
- **Columns.** Each column of each check is a column of the panel, in the order of the spec, placed before the Title. Any number of checks and columns up to the limits works. Labels and keys are yours. Hide, drag, resize and Reset work as for the other columns. A column no item has a cell in yet is hidden until it has one, as for the fixed columns.
- **Cells.** A cell shows the field of the item's check row as text. `progress` reads `3/7`, `costUsd` reads `$0.50`, `state` takes the colour of the state. A long value is cut and the full text is the tooltip. There is a dash when the runner source has not answered yet, the row is stale, or the field is absent; the tooltip says why. A failed poll shows its error in the tooltip. In a narrow panel, which has no header row, each cell starts with its label.
- **Where the values come from.** The runner source prints them in `fields`, a flat object of text, numbers and true/false; see [RUNNERS.md](RUNNERS.md#output). The standard fields (`state`, `detail`, `step`, `progress`, `costUsd`) need no `fields`.
- **Not in the Jobs panel.** Check rows are part of the pipeline, like the run a watch step waits on: the Jobs panel does not list or count them, and they never reach the arbiter.
- **Limits.** At most 5 checks and 8 columns per check. The `maxIds` of the runner source counts the ids of all items and checks of the pipeline: `pipeline_start` refuses a spec that would exceed it and names the runner source. Every item and check has its own runner, and the runners of one runner source share one request queue (one request per queue tick, see [RUNNERS.md](RUNNERS.md#queue)), so many checks on one runner source are spread over time, not run at once. Set a long `every` (a check row is not polled again before it passes). A manual refresh in the Jobs panel polls every row at once. The start of a pipeline also refuses a pool that is too large for the runner source's `maxIds`, and so does raising the pool in the panel (409). `pipeline_start` also refuses a check whose runner source is not approved, disabled, changed, or whose id does not pass `idPattern`; the error names the check. Rows are rebuilt after a restart.
- **Secrets.** `fields` are written to the event log like the rest of the runner source output: never print secrets.

![Pipeline deploys with two checks: the Pods ready, Cluster and Rollout columns beside the item lines, one cell with a dash](screenshots/pipeline-checks.png)

## Escalation, caps and budget

An item escalates when its target is `escalate`, when no `on` entry matches the verdict, when attempts are used up and `on_exhausted` is `escalate`, when its collect failed, or when a cap stops it. Jarvis posts one `ESCALATE:` line about that item in the chat at once (item, step, reason), with no table. The item waits.

You answer in chat. Jarvis calls `pipeline_advance` with `resolve`: `retry` (the same step), `skip`, or `step:<name>`. The attempts reset. A retry or step needs a free pool slot, and the goal must not be covered already. An item escalated at a serial step blocks that step's queue until you resolve it; a resolve into a serial step starts no extra agent, and the result names the agent or says the item is first in line.

| Rule | Default | Effect |
|---|---|---|
| `escalate.same_failure` | 3 | The same `SIGNATURE` on this many items pauses the pipeline. Resume with `resume: true`. |
| `escalate.open_escalations` | 2 | No new item starts while this many items are escalated. |
| `max_attempts` and `on_exhausted` | 2, `escalate` | Bound each fix loop. |
| `budget_usd` | none | At 80% a notice. At 100% the pipeline pauses. |
| Live agent cap | `pool` x 10 | A move that needs more step agents escalates and pauses the pipeline. |
| Spawn cap | `goal.done` x 8; with `all`: 20 per listed item, 400 for an `agent` source | Same. |
| No progress | 6 hours | When items are in flight and none reached `done` in 6 hours, a notice. Nothing pauses. |

The budget counts the spend of the step agents and of intake agents when they end. It does not count the arbiter.

## What you see

- **Chat.** The server posts only lines that need you, with no arbiter turn: one `ESCALATE:` line per escalated item (item, step, reason); one `budget: $X of $Y spent (80%)` line, once; one `ESCALATE: budget ... pipeline paused` line, and one line for any other pause the server starts (a cap, a failed spawn); and when the pipeline ends, `pipeline <id> finished: N done, N skipped, N escalated` followed by each escalated item with its reason. Plain moves, and a pause, resume, stop or reload you ask for, post nothing. The pipeline panel updates on every change; `pipeline_status` gives the table.
- **Pipeline panels.** Each pipeline is a collapsible section of its own, like `Jobs` and `Open items`, titled `Pipeline <name>`. There is no Pipelines tab and no group row. The header summary starts with `paused` for a paused pipeline and the `pool N` of an unfinished one (`pool N (draining)` while more items run than the pool allows), then counts items, for example `pool 4 · 2 in progress · 1 needs you · 1 done · 1 skipped · 1 queued · 5 total` (a part with 0 is left out; `queued` and `total` need a `list` source, and `queued` is 0 once the pipeline ended and never more than a numeric goal can still start; a numeric goal that differs from the total adds `goal N`). It shows no spend. The finished items fold into one line, `2 finished (1 done, 1 skipped)`, or `N done` when none was skipped. A section is open by default; with several pipelines they are all folded until you open them. A finished or stopped pipeline folds itself.
- **One line per item.** An item in flight or escalated (at most 50 per pipeline) is one row drawn like a row of the Jobs panel, with a coloured bar on its left (cyan running, amber needs you or is in line, red when the run it waits on failed) and separate cells: the ticket id (the link to the tracker when the item has an http(s) `link`), the status, which names only the step (`launch`) or, at a watch step, the runner source it waits on (`zenml-runs`), as the bar already shows the state; `needs you` for an escalated item and `Run failed` when the run failed, `retry 2/3` from the second attempt on, the run's progress bar and step count (`0/8`), then the agent's id with no label (`launch-3p1n6`, a button that opens it) or the whole run id (a link to the run when the runner source gives one, cut with `…` only when the room is short; the run step is in the status tooltip) with the label the runner source gave the run beside it (left out when it is empty or repeats the item's title), then the title, dim, which is cut with `…` first, and last the run's elapsed time (`0m 42s` under a minute, `0h 03m` after; the Jobs panel shows its times the same way). The status is never a link. An item without a ticket (no link, and a title that does not start with its id) shows its title in the ticket's place. A title that starts with the id shows the id once. A narrow section (the default 440 px) takes two lines per item, as a job does: ticket, title and time, then the small line with the status, retry, progress and agent or run. An item whose agent a server restart cut off says `Interrupted by a restart`.
- **Resize the columns.** In a wide section the right edge of every column takes the same drag handle as the Jobs columns: drag to set the width, double-click to reset. The width is kept per panel in the browser.
- **Reorder the columns.** In a wide section a header row names the columns. Drag a name to another place (a line shows where it lands) and the whole column moves, in every row; Alt+Left or Alt+Right on a focused name moves it one place; double-click a name to restore the default order (double-click only, there is no key). The order is kept per panel in the browser, the Jobs panel has the same header and moves. A column no item fills is 0 wide (unless a width was saved for it), has no name to grab and is skipped by Alt+Arrow. The reason line of an item that needs you spans the whole row, whatever the order. A width is the column's own, it does not change when the column moves to or from the first place.
- **Hide columns.** The ⋮ button at the right end of the header opens a list with one checkbox per column, in the current order: untick a column to hide it in the header and every row (its track goes away, the others share the room). Ticket is always shown (`always`); a column no item fills is marked `empty`; the button shows how many are hidden. Esc, a click outside or Tab out closes the list (Esc puts the focus back on the button); arrow keys move between the boxes. `Reset columns` restores the default order, widths and shown columns of the panel. The choice is kept per panel in the browser; the narrow layout ignores it and shows every column. The Jobs panel has the same button (Job is always shown). Hiding the column that took the free room (Title here, Detail in Jobs) leaves the free room at the right end: columns no row fills stay 0 wide.
- **Check columns.** A pipeline with `checks` has one more column per check column, each with its label in the header. See [Checks](#checks).
- **A run an item waits on.** It is shown in the item's row, not as a row of the Jobs panel: the Jobs panel hides runs that pipelines wait on and does not count them.
- **Needs you.** An escalated item has an amber bar on its left, `needs you` as its status and the reason on a second line in amber. Escalated items are sorted first, and the tab of the workspace shows `◐N`.
- **Finished items.** They fold into one line, `N done`, or `N finished (a done, b skipped)` when an item was skipped. A click lists the last 10, with their tracker links.
- **Empty.** A pipeline with no item yet says `No items yet. Pipeline is idle.`
- **Ended pipelines.** A stopped or done pipeline cannot be removed by hand. Its in-flight and escalated items show as `Stopped at <step>`, with no agent button and no escalation text, and count as nothing running. The panels keep the last 5 ended pipelines (in the order they started) and drop the older ones. Running and paused pipelines always show. The pipeline itself stays in `pipeline_status`.
- `enabled: false` in `runners.json` turns off the Jobs panel. The pipeline sections stay, but a waiting item shows only the name of the runner source: the progress, time and link come from the Jobs panel. The pipelines run and post their chat lines as before.

![Two jobs, then Pipeline ultimate in a wide panel: one item escalated with its reason, one waiting on a run with its progress, run id and elapsed time (the last column), one running a retry and one running, each with its agent](screenshots/pipeline-panel.png)


The same section in a narrow panel:

![The same panels 440 px wide: each item takes two lines like a job: ticket, title and time, then the status line](screenshots/pipeline-panel-narrow.png)

## Controls in the panel

![A paused pipeline: amber rule on the head, amber paused, Resume, Reload and the pool stepper](screenshots/pipeline-controls.png)

The head of the panel of a running or paused pipeline has three controls. None of them wake the arbiter or writes to the chat: the panel shows the result.

- **Pause and Resume.** One button. `Pause` means no new item starts and a serial queue is held; the agents at work keep working. A paused pipeline shows an amber rule on the head and an amber `paused` in the summary, with the reason under the head when the server paused it (a cap, a failed start, the budget). `Resume` starts items again. After a budget pause the pipeline goes on without a limit: the budget is checked only when spend crosses it, so it stops again only when you raise the budget and the spend crosses the new value. A cap or a failed start that is still the case pauses it again at once, with the new reason. A folded panel shows the reason in the summary and in the tooltip of the head. The button stays when the panel is folded.
- **Reload.** `Reload` next to Pause reads the spec file again, the same as `pipeline_start {pid, reload: true}`, with no arbiter turn. It asks twice: the first click turns it into an amber `Confirm?`, the second one within 3 seconds reloads; it reverts on its own, on Escape and when the pointer or focus leaves. A refusal shows as a toast with the server text; so does a success, with its warnings and with `nothing to reload` for an unchanged file. It stays on a paused or folded pipeline and goes when the pipeline ends.
- **Pool stepper.** `pool [-] 4 [+]` sets the pool from 1 to the maximum (50 unless `JARVIS_PIPELINE_MAX_POOL` says otherwise) while the panel is open. A click changes the shown number at once (dimmed until it is applied) and sends nothing; one request goes out 800 ms after the last click with the final value, and none when that is the value the pipeline already has. A bigger pool starts items at once while the pipeline runs. A smaller pool stops nothing: running agents finish their item, nothing new starts until fewer items than the pool are in flight, and parked agents above the new pool are used up or rotated out. While more items run than the pool allows, the summary says `pool 2 (draining)`. The summary shows `pool N` before the counts, also when the panel is folded.
- **The pool is yours until the pipeline ends.** The value is stored as a `pipeline_pool` event, so it survives a restart. The spec file is not changed. A `reload` of the file keeps the pool from the stepper, and `pipeline_status` says `pool 2 (set in UI, file says 4)`.
- **A refused click.** A click on a stale panel (the pipeline ended or was paused by the arbiter a moment ago) shows the server's text in a toast, such as `Could not pause: 409 pipeline demo is paused, not running`. The controls are disabled while a request runs. An ended pipeline has no controls.
- **No Stop button.** Stopping ends the step agents: ask Jarvis (`pipeline_stop`).

## Restart and reset

- The event log is the source of truth. A server restart rebuilds each pipeline from its events: items, attempts, verdict history, spend, status and the pool set in the panel.
- A step agent cut off by a restart sends no report. After the restart the arbiter gets one note per such item with the call `pipeline_advance(..., retry: true, agent: ...)`. The retry runs the step again and uses no attempt. An intake agent is restarted the same way with verdict `partial`.
- A serial step keeps its queue and its block. A running queue with no agent gets one note with `retry: true` for the head item; see [Serial step and queue](#serial-step-and-queue).
- A watch step whose external status turned final during the restart gets its suggestion line again.
- The no-progress notice may repeat once.
- After a context reset of the arbiter, the seed carries one line per live pipeline with its counts and `pipeline_status`. The arbiter reads the full table before it acts.

## Settings

| Variable | Default | Effect |
|---|---|---|
| `JARVIS_PIPELINES` | `1` | `0` turns pipelines off: no pipeline tools and no prompt text for the arbiter. |
| `JARVIS_PIPELINE_MAX_POOL` | `50` | Largest pool of a pipeline (spec `pool`, panel stepper, `pool` action): a whole number >= 1, read at each validation; an invalid value warns once and uses 50. Lowering it does not shrink the pool of a pipeline that already runs |
| `JARVIS_GIT_TIMEOUT_MS` | `120000` | Timeout in milliseconds of each git call of the collect and branch steps. |

## Write your own pipeline

This example is a reading list: each paper is summarized, then fact-checked, and a failed check goes back to the summary.

1. **Name the item.** One paper: an id (`p1`) and a title.
2. **Choose the source.** The papers are known, so `source.kind: list`. For a long list use `file`. For a tracker use `agent`.
3. **Set the goal and the pool.** `goal: {done: all}`, `pool: 2`.
4. **Pick the steps.** `summarize` writes a file, `check` reads it against the paper.
5. **Say what each verdict means in the prompt.** `verified`: done. `partial`: try again. `failed`: the work is wrong.
6. **Route failures.** `check` sends `failed` back to `summarize`. `summarize` sends `failed` to `escalate`.
7. **Bound the loops.** `summarize` allows 3 attempts, `check` the default 2, so the loop ends. An item that runs out escalates. `pipeline-check` warns when every step of a failed-loop allows more than 2.
8. **Choose `workdir`.** These steps need no repository, so `workdir: none`.
9. **Check it.** Run `jarvis pipeline-check <notes>/pipelines/papers.yaml`. Fix every error. Read each warning.
10. **Start it.** Ask Jarvis "start pipeline `papers`". Or let a builder agent do steps 1 to 9 with `templates/pipelines/SKILL.md`: it writes and checks, and you start.

```yaml
# Reference: docs/PIPELINES.md
pipeline: papers
version: 1
description: Summarize each paper and fact-check the summary
source:
  kind: list
  items:
    - {id: p1, title: First paper, link: "https://example.com/p1"}
    - {id: p2, title: Second paper, link: "https://example.com/p2"}
    - {id: p3, title: Third paper, link: "https://example.com/p3"}
goal: {done: all}
pool: 2
start: summarize
steps:
  summarize:
    agent: {name: summarizer, model: sonnet, effort: low}
    workdir: none
    prompt: |
      Summarize {{item.title}} ({{item.link}}) in {{reports_dir}}/{{item.slug}}.md. Attempt {{attempt}}/{{max}}.
      Problems found by the last check: {{last_report}}.
      Report `REPORT: <path>`. VERDICT verified when the summary is written.
    on: {verified: check, partial: summarize, failed: escalate}
    max_attempts: 3
  check:
    agent: {name: checker, model: opus, effort: medium}
    workdir: none
    prompt: |
      Check {{last_report}} against {{item.link}}. Change nothing. Problems to {{reports_dir}}/{{item.slug}}-check.md, then `REPORT: <path>`.
      VERDICT verified when every claim holds, failed when one does not.
    on: {verified: done, partial: check, failed: summarize}
```

## Known limits

- `jarvis pipeline-check` does not read runner source approvals. It warns about each `watch` step, and `pipeline_start` does the real check.
- The budget counts only step agents and intake agents. The arbiter's own spend is not in it.
- The collect step needs a git identity (`user.name`, `user.email`) in the project repo. Without it the item escalates; set them and answer with `retry`.
- The spec is a snapshot. An edit of the file changes nothing until `reload`.
- Jarvis does not parse the report lines (`REF`, `REPORT`, `SIGNATURE`, `ITEM`): the arbiter copies them, and the server checks only the `ref` of a watch step. The one exception is `auto_advance` (see [Auto-advance](#auto-advance)), which reads `REPORT`, `REF` and `SIGNATURE` of a clean `verified` report.
