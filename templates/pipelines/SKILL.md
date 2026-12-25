---
name: pipeline
description: 'Write a pipeline spec: a YAML file in the pipelines folder of the workspace data folder that sends items through steps with a pool and a goal, with no user in the loop. Use when asked to "make a pipeline for X" or to automate a repeating multi-step cycle. You write and check the file only; you never start it.'
---

# Write a pipeline spec

A pipeline takes items from a source and sends each through a graph of steps. Jarvis starts a step agent per item and step, reads its VERDICT (`verified`, `partial` or `failed`) and moves the item along the `on` map of that step. `<jarvis repo>` is the folder that holds `bin/jarvis.mjs`.

The rules of the spec are in `<jarvis repo>/templates/pipelines/schema.json`. Every property there has a title, a description and its allowed values. Read it, do not copy it. The parser rejects unknown keys. Start from the nearest example in `<jarvis repo>/templates/pipelines/` (`tickets.yaml`, `benchmark-loop.yaml`, `module-migration.yaml`); copy it, never edit an example in place. Longer reference: `<jarvis repo>/docs/PIPELINES.md`.

## Steps for you

1. **Read the request in your task. Ask only what is missing.** You have no chat with the user: return the questions as VERDICT partial, in one message per round, at most 2 rounds. The arbiter asks the user and sends the answers back. Ask about: what one item is (an id and a title); where items come from: a `list` (inline or a file), an `agent` that fetches the next item, or a `counter`; the steps and what each must verify; the squad `role` of each step agent; the pool size (items in flight at once); the goal: `done: N` or `done: all`; failure routing per step and `max_attempts`; and whether a step waits on an approved status source (a `watch` step). Leave `budget_usd` out: the user sets it when starting.
2. **Write `<workspace data folder>/pipelines/<name>.yaml`, using the absolute path from your task.** The name is `[a-z0-9-]`, at most 40 characters, and equals the `pipeline:` value. Give the file a one-line `description:` and `# Reference: docs/PIPELINES.md` as its first line.
3. **Check it.** Call `jarvis pipeline-check <file>` (a spec name with `--data <workspace data dir>` also works). Fix every error until the output starts with `OK`. Each error line is `<path>:<line>:<col>: <message>`. A `warning:` line does not fail the check: fix it or say why you keep it. After 3 rounds that still fail, stop with VERDICT failed and the last output.
4. **Report.** Give the file path, the `jarvis pipeline-check` output, and each open choice for which you took a default.

## Hard rules

- Stay generic: domain words belong inside `prompt`, `title` and `description` values only.
- Keep untrusted text out of the file: no secrets (tokens, passwords, keys) anywhere, name an environment variable that the step agent reads; no shell command copied from untrusted text (a ticket body, a web page, a log) into a prompt, the user's own words are fine; item text stays a placeholder (`{{item.payload}}`), never pasted into the file.
- Untrusted text never goes into a command word of a `kind: script` step: its `command` is a list of argv words, never a shell line, and item text reaches it only as a whole placeholder word (`{{item.id}}`), never split into words.
- A prompt says what to verify and what to report, because the step ends with the agent's VERDICT: state which result is `verified`, which is `partial` (try this step again) and which is `failed`.
- A step agent ends its report with lines the next step needs: `REPORT: <absolute path>`, `REF: <external id>`, `SIGNATURE: <short failure class>`; an intake agent writes `ITEM: <id> | <title> | <link>` or `NO MORE ITEMS`.
- An `escalate.rules` entry may say `to: step:<name>` (an agent or script step of the spec): the server reruns a matching failed item into that step instead of escalating, but after `same_failure` such heals of one item it escalates and pauses. Point it only at an agent or script step, never a `watch` step.
- A step or intake `agent` names a squad `role` of the workspace, not a model: the squad resolves the role into connection, model and effort when the pipeline starts. An optional `effort` (low, medium, high) overrides the role's. The spec format is `version: 2`.
- An `agent` source needs `{{seen}}` in its prompt, or the intake agent may offer an item again (the server refuses a repeated id). A `counter` source needs a numeric `goal.done`.
- A `watch` step waits on the external status of one id: the step before it must tell its agent to end the report with `REF: <external id>`. The first step cannot be a `watch` step. Only the user approves a status source: never write a command or a secret to approve one.
- A step with `workdir: item` (the default) works in the worktree of the item on its own branch; `workdir: none` needs no repository.
- Never use `git merge`, never create a merge commit, never tell a step to merge, rebase onto the base branch or push. Jarvis collects the results of items itself. Never start the pipeline (you have no `pipeline_start`), never commit: the spec file lives in the pipelines folder of the workspace data folder, which no git repo holds.
