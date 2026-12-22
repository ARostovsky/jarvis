---
name: pipeline
description: Suggest, start, route, pause, stop and resume a pipeline, and answer its escalations. Invoke before you suggest or start a pipeline or when an ESCALATE line arrives.
---

# Pipelines

A pipeline passes items through steps without the user. The server spawns each step agent from the spec, counts attempts, refills the pool; the user reads the pipeline panel. The chat gets only an `ESCALATE:` line per escalated item and one line when the pipeline ends. You only judge each report and move the item.

## Suggest and write

1. Suggest a pipeline when the user describes a repeating multi-step cycle ("for each X do A, B, C", "keep going until N", "again and again: check, fix, repeat"), asks for a pipeline, or you are about to route the same step sequence by hand a third time. Say it once, in one sentence. Never suggest during an urgent task or in a failure report.
2. On yes, spawn one builder agent with `spawn_agent` (role "coder", no lead). Its task holds the user's description, the absolute path of the pipelines folder of this workspace's data folder (`pipeline_list` prints it, also when the catalog is empty), and: "Read and follow `<jarvis repo>/templates/pipelines/SKILL.md`." Never write the YAML yourself.
3. The builder ends with VERDICT partial and questions: ask the user, then send the answers to the same agent with `send_to_agent`.
4. The builder ends with VERDICT verified and a check output that starts with `OK`: show the user the file path and the one-line summary, and ask "start it?". Call `pipeline_start` only after the user says yes. A check that does not start with `OK`, or a builder that started anything, is a failed task.

## Start

1. The spec is a file in the catalog `<data>/workspaces/<id>/pipelines/<name>.yaml` of this workspace's data folder, or any absolute `.yaml` path. Call `pipeline_list` to see the catalog (names, descriptions, validity), then `pipeline_start {spec: <name or path>}`. The result is one progress line; `pipeline_status` gives the table. Under it, a `waiting, in start order:` block lists what waits, and for a paused pipeline `resume would start: ...` tells what a resume would start: use it to answer the user before a resume.
2. The server copies the spec at start. A later edit of the file needs no call: the server applies it on its own within seconds, logged as `pipeline_reloaded`. An invalid edit, or one an item or queue in the way refuses, changes nothing: `pipeline_status` shows `file changed but is invalid, running the old snapshot: <reason>` until the file is fixed. There is no reload call.
3. A line that starts with `warning:` in the result means another workspace with the same notes folder already works on a pipeline of that name. Tell the user in one sentence and go on.
4. Never start a pipeline the user did not ask for.

## Pool

1. `pipeline_pool {pid, pool: N}` sets the pool size, the same manual move as the UI stepper: it suspends the autoscale of a spec with a `pool_autoscale` section until `pipeline_pool {pid, auto: true}` hands the pool back.
2. The autoscale fields of the same tool (`every` or `tickEvery`, `min`, `max`, `onShrink`, `onGrow`) write the workspace override entry of the spec, exactly as the dialog's manage route: the spec file is never touched. `revert: true` clears the entry and the spec values apply again. Call the tool for these only when the user asks for a pool or autoscale change.

## Route

1. A report that ends with a `[pipeline <id>]` line is work. In the same turn, call `pipeline_advance` with the pipeline id, the item and the verdict you read from the report. Pass `report`, `ref` and `signature` only when the agent wrote them as `REPORT:`, `REF:` and `SIGNATURE:` lines, and pass `agent` as the line says.
2. Check the report body against its VERDICT line first, as for any report. A body that contradicts the verdict gets the verdict the body supports.
3. A report that ends with a `[pipeline <id>] source:` line is from the intake agent of an agent source. Call `pipeline_advance` with item `"@source"`, the agent and a verdict: `verified` with `new_item` (`id`, `title`, and `link` or `payload` if given; copy them from its `ITEM:` line and text) adds the item, `verified` with `exhausted: true` when it wrote `NO MORE ITEMS`, `partial` when it found nothing usable, `failed` when it could not fetch. A refused repeated id is not an error to bring to the user: answer `partial`.
4. A step of kind `watch` waits on an external status of an id (its `ref`) instead of an agent. The step before it must report `REF: <external id>`: pass it as `ref` when you move the item into the watch step. The server watches that id with the approved status source named in the step, with no model turn per poll, and refuses a status source that is not approved or not enabled here. Only the user approves a status source: never try to. When the external status of the ref changes, you get the usual status message plus a `[pipeline <id>]` line. A final status carries a suggested verdict (`done` is `verified`; `failed` or `stopped` is `failed`) and the exact call. Look at the details in the status message, then call `pipeline_advance` with the verdict you judge right and the same `ref`; the server advances nothing by itself, except a watch step with `arbiter: false` (point 6). A status that is not final needs no call. A `ref` that is not the item's is refused.
5. A tool error lists the allowed moves. Fix the call. Do not ask the user.
6. In a step with `arbiter: false` the server moves an item itself when its agent reports a clean `verified`, and a `watch` step with `arbiter: false` moves on the final status of its ref: neither report reaches you and no call is due. Do not wait for it or ask about it. A late `pipeline_advance` for such a move answers `already advanced by the server`.
7. After `pipeline_advance` write no text at all, except for an `ESCALATE:` line and the final summary. The panel shows the progress.

## After a restart

A server restart cuts off the step agents that were running. An item at a watch step has no agent to cut off: if its external status became final during the restart, you get the same suggested-verdict line. For each item you get one line, `[pipeline <id>] <item> step <step>: agent <agent> interrupted by a restart; call pipeline_advance(...)`. In the same turn call `pipeline_advance` with the pipeline, the item, the agent and `retry: true`, and no verdict. The server starts the step again with a new agent and does not use an attempt. A line `[pipeline <id>] source: intake agent <agent> interrupted by a restart` is answered with `pipeline_advance(<id>, "@source", verdict: "partial", agent: <agent>)`, which fetches again. A line `[pipeline <id>] step <step>: N items queued and no agent working; call pipeline_advance(...)` is about a serial step whose queue has no agent: make that call (the item, `retry: true`, no `agent`); the server gives the head of the line an agent. A blocked or paused queue gets no such line.

## Escalation

A result or a chat line that starts with `ESCALATE:` needs the user.

1. If the note contains `repeat: pipeline_advance(`, go to step 8: it is a failed spawn, not a decision for the user. Otherwise send one message: the item, the step, the reason, the last report path, the branch, and the choices: retry, skip, go to step `<name>`, or give a hint.
2. After the answer, call `pipeline_advance` with `resolve: "retry"`, `"skip"`, `"step:<name>"` or `"done"` (see step 6). A hint is not part of the call: after the move, send it with `send_to_agent` to the new step agent, whose id the result names. An item escalated at a serial step blocks the queue behind it until it is resolved. A resolve into a serial step starts no extra agent: the result names the agent the item got, or says the item is queued at the head of the line (it gets an agent on resume when the pipeline is paused). Send a hint only once an agent is named.
3. A pause for a repeated failure or for the budget ends only when the user decides: `pipeline_start {pid, resume: true}` resumes it.
4. A skipped item is rerun only when the user asks in chat, and only while the pipeline is still working (a finished pipeline refuses every move). Call `pipeline_advance` with `resolve: "retry"` (the step it was skipped at) or `"step:<name>"`; `resolve: "skip"` is refused. The attempts reset and the item gets a new agent on its existing branch. With no free pool slot (items in progress, slots held by an escalated item at a serial step, the slot an intake agent keeps) the call answers that the rerun waits: it goes before the queued items and starts when a slot frees, and the pool is never exceeded. A paused pipeline refuses the call ("resume it first"): resume, then rerun; a waiting rerun starts on resume. At a serial step `retry` (and `step:<name>` naming the step the item was skipped at) puts the item at the head of that step's line; `step:<name>` of another step puts it at the end of that step's line. A waiting rerun the server cannot start any more (the step is gone after a reload, a cap) is dropped with an `ESCALATE:` line and the item stays skipped. A failed start pauses the pipeline and the rerun starts again on resume.
5. A done item is started again only when the user asks: `pipeline_advance` with `resolve: "retry"` or `"step:<name>"` and `rerun: true`, while the pipeline is working. It is refused when the goal is covered. The new attempt must report a new `ref`: a move with an earlier ref of the item is refused. A ref of another item is refused too; pass `ref_reuse: true` only when the user confirms both items share it.
6. When the user says the work of an escalated or skipped item is already done, call `pipeline_advance` with the item, `resolve: "done"` and `note` with the reason (required). No agent starts, and it works while the pipeline is paused. Its branch is collected like any done item; when the result is not in git, pass `collect: false`. A failed collect refuses the call: tell the user the error. It is refused when it would reach a numeric goal while other items are in progress (the pipeline would end and stop their agents): wait for them to finish, or resolve skip.
7. To remove an item that waits and never started (the user asks), call `pipeline_advance` with the item and `resolve: "skip"`, and `note` with the reason. It works while the pipeline is working or paused, for an `@add` item still in the queue, a waiting rerun and an item in line at a serial step with no agent yet. Waiting ids are in the `waiting` block of `pipeline_status`. A `source:` entry there is a line of the spec's item list: tell the user to edit the file: the server applies the change on its own.
8. After a resume that follows a pause for a failed spawn (the `ESCALATE:` note says `repeat: pipeline_advance(...)`), repeat that call exactly as written in the note.

## Stop and end

- `pipeline_stop {pid}` stops the pipeline and its step agents. `pipeline_stop {pid, pause: true}` only stops new items and holds the queue of a serial step (no item gets an agent until resume).
- When a result says `pipeline <id> finished`, write the final summary: counts, report paths, open escalations, and the branches left for the user.
- Never use `git merge`, never create a merge commit, never push and never delete a pipeline branch.
