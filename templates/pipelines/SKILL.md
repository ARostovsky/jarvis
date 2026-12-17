---
name: pipeline
description: 'Write a pipeline spec: a YAML file in the notes folder that sends items through steps with a pool and a goal, with no user in the loop. Use when asked to "make a pipeline for X" or to automate a repeating multi-step cycle. You write and check the file only; you never start it.'
---

# Write a pipeline spec

A pipeline takes items from a source and sends each through a graph of steps. Jarvis starts a step agent per item and step, reads its VERDICT (`verified`, `partial` or `failed`) and moves the item along the `on` map of that step. A step may send an item back to an earlier step (a fix loop), bounded by `max_attempts`. Longer reference: `<jarvis repo>/docs/PIPELINES.md` (`<jarvis repo>` is the folder that holds `bin/jarvis.mjs`).

## Steps for you

1. **Read the request in your task. Ask only what is missing.** You have no chat with the user: return the questions as VERDICT partial, in one message per round, at most 2 rounds. The arbiter asks the user and sends the answers back. Ask about:
   - what one item is (an id and a title; a link and a payload are optional);
   - where items come from: a `list` (inline or a file), an `agent` that fetches the next item (with its query), or a `counter`;
   - the steps, and what each one must verify;
   - the pool size (items in flight at once);
   - the goal: `done: N` or `done: all`;
   - failure routing per step: retry, back to an earlier step, skip, or escalate to the user; and `max_attempts`;
   - the escalation values. Leave `budget_usd` out: the user sets it when starting;
   - whether a step waits on an approved status source (a `watch` step).
2. **Start from the nearest example** in `<jarvis repo>/templates/pipelines/` (`tickets.yaml`, `benchmark-loop.yaml`, `module-migration.yaml`). Copy it. Never edit the example in place.
3. **Write `<notes>/pipelines/<name>.yaml`.** Use the absolute path from your task. The name is `[a-z0-9-]`, at most 40 characters, and equals the `pipeline:` value. Give the file a `description:` line (one line, at most 200 characters) and `# Reference: docs/PIPELINES.md` as its first line.
4. **Check it.** Call `jarvis pipeline-check <file>` (a relative path or `jarvis pipeline-check <name> --notes <notes dir>` also work). Fix every error until the output starts with `OK`. Each error line is `<path>:<line>:<col>: <message>`. A warning does not fail the check: fix it or say why you keep it. After 3 rounds that still fail, stop with VERDICT failed and the last output.
5. **Report.** Give the file path, the output of `jarvis pipeline-check`, and each open choice for which you took a default.

## Rules

- Stay generic. Domain words belong inside `prompt`, `title` and `description` values only. Never add a field that the table below lacks: the parser rejects unknown keys.
- Keep untrusted text out of the file:
  - no secrets (tokens, passwords, keys): name an environment variable that the step agent reads;
  - no shell command copied from untrusted text (a ticket body, a web page, a log) into a prompt; the user's own words are fine;
  - item text stays a placeholder (`{{item.payload}}`), never pasted into the file.
- Never use `git merge` and never create a merge commit. Never tell a step to merge, rebase onto the base branch or push. Jarvis collects the results of items itself.
- Never start the pipeline (you have no `pipeline_start`), never commit, and never use git in the notes folder.
- A step with `workdir: item` (the default) works in the worktree of the item on its own branch. Use `workdir: none` for a step that needs no repository.
- `agent.reuse` keeps a step's agent for the next item (limits `items`, `tokens`, `usd`). Offer it only for a step that does short, independent work per item, with `workdir: none` and a prompt that does not depend on earlier items. The agent gets each new item as a message, so the prompt must stand alone. Never on a review step. `jarvis pipeline-check` warns about both.
- `agent.serial: true` makes a step a queue: its items are worked one at a time, first in first out, and any escalated item still at the step blocks it until it is resolved (retry, skip or a move to another step). For a strict queue use `serial: true` with `max_attempts: 1`, `workdir: none` and `reuse`, and leave `on.partial` and `on.failed` unset or `escalate`, and `on_exhausted` at its default: a failed item then stops the queue at once instead of running again. Reuse across items needs `workdir: none`. With `max_attempts` above 1 a fresh agent retries the failed item at the head of the queue. `pool` bounds the queue length, not the agents at work.
- A prompt says what to verify and what to report, because the step ends with the agent's VERDICT. State which result is `verified`, which is `partial` (try this step again) and which is `failed`.
- An `agent` source needs `{{seen}}` in its prompt, or the intake agent may offer an item again (the server refuses a repeated id). Its report ends with `ITEM: <id> | <title> | <link>` and the item text, or `NO MORE ITEMS`. A `counter` source needs a `goal.done` number.
- A `watch` step waits on the external status of one id. The step before it must tell its agent to end the report with `REF: <external id>`, an id the status source accepts, because the arbiter passes it on. The first step cannot be a `watch` step. `jarvis pipeline-check` warns about each watch step: `pipeline_start` refuses a spec whose status source is not approved and enabled for the workspace. Never write a command or a secret to approve one: only the user approves a status source. Route the verdicts: `verified` when the external status is `done`, `failed` when it is `failed` or `stopped`; the arbiter confirms each one. Give a `failed` verdict a step that looks at the cause, with `max_attempts` to bound the loop. When an item leaves a watch step by `resolve` and its status source can cancel, the reply names `cancel_runner(...)` for the external id: nothing is cancelled for you, call it only when the user asks.

## Fields

Every key the parser accepts. Anything else is an error. Targets of `on` and `on_exhausted` are a step name, `done` (counts toward the goal), `skip` (the item ends without counting) or `escalate` (the item waits for the user). A missing `on` key means `escalate`.

| Field | Rule |
|---|---|
| `pipeline` | required, name `[a-z0-9-]`, 1 to 40 chars |
| `version` | `1` (the format version; missing reads as 1; keep it explicit in new specs; a version newer than Jarvis knows is refused; an older one warns with the changes since it, migrate by hand: `docs/FORMAT-CHANGES.md`; an optional new field is not a version change) |
| `description` | optional, one line, at most 200 chars; shown by `pipeline_list` |
| `source` | required, one of three kinds, chosen by `source.kind` |
| `source.kind` | `list`, `agent` or `counter` |
| `source.items` | `list`: inline entries, at most 500; give `items` or `file`, not both |
| `source.items[].id` | required, unique in the list, at most 200 chars |
| `source.items[].title` | required, at most 200 chars |
| `source.items[].link` | optional, at most 2000 chars |
| `source.items[].payload` | optional free text, at most 4000 chars |
| `source.file` | `list`: absolute path of a file with one JSON object per line (`id`, `title`, optional `link`, `payload`); read at start and on reload; items are tracked by id, so a reload starts each new id once and never restarts a known id |
| `source.agent` | `agent` source: the intake agent |
| `source.agent.name` | required, at most 60 chars |
| `source.agent.model` | optional: `haiku`, `sonnet` or `opus` |
| `source.agent.effort` | optional: `low`, `medium`, `high`, `xhigh` or `max` |
| `source.prompt` | `agent` source, required, at most 8000 chars: how to fetch the next item. `{{seen}}` is the list of item ids already taken, `{{goal}}` the goal |
| `source.title` | `counter` source, optional: the title of each item, `{{n}}` is its number; the item id is `<pipeline>-<n>` |
| `goal` | required |
| `goal.done` | required: a number >= 1, or `all` (the source ends and the pool is empty). `all` needs a source that ends: not a `counter` |
| `pool` | required, items in flight, 1 to 50 (`JARVIS_PIPELINE_MAX_POOL`) |
| `branch` | optional, default `hatari/{{item.slug}}`: the work branch of each item. Must start with `hatari/`, contain `{{item.slug}}`, and use only a-z 0-9 / _ . - besides it |
| `base` | optional, default `main`: the branch that new work starts from |
| `reports_dir` | optional absolute path (a-z A-Z 0-9 _ . / -, no `..`) for the reports of the step agents |
| `budget_usd` | optional number >= 0; leave it out, the user sets it at start |
| `auto_advance` | optional boolean, default false; true: the server moves an item on by itself when its step agent reports a clean `verified` (no failure `SIGNATURE`, next step is an agent step); everything else still goes to the arbiter. Set it only when asked |
| `escalate` | optional |
| `escalate.same_failure` | default 3: the same failure signature on this many items pauses the source |
| `escalate.open_escalations` | default 2: no new items while this many wait for the user |
| `start` | required: the name of the first step |
| `steps` | required: a map of step name to step, at most 30 steps. A name is `[a-z0-9][a-z0-9_-]`, at most 40 chars, and not `done`, `skip` or `escalate` |
| `steps.<step>.kind` | `agent` (default), or `watch` |
| `steps.<step>.agent` | `agent` step: who does it |
| `steps.<step>.agent.name` | required, at most 60 chars |
| `steps.<step>.agent.model` | optional: `haiku`, `sonnet` or `opus` |
| `steps.<step>.agent.effort` | optional: `low`, `medium`, `high`, `xhigh` or `max` |
| `steps.<step>.agent.reuse` | optional: `true` or an object. The agent waits for the next item of this step instead of stopping, until a limit is hit. Use it only with `workdir: none` (with `workdir: item` the agent is reused within one item only); avoid it on review steps, which lose their fresh eyes |
| `steps.<step>.agent.reuse.items` | optional, default 5: items one agent serves before it is replaced |
| `steps.<step>.agent.reuse.tokens` | optional, default 80000: context size at which the agent is replaced |
| `steps.<step>.agent.reuse.usd` | optional: spend of one agent at which it is replaced; no limit by default |
| `steps.<step>.agent.serial` | optional boolean, default false. `true`: the step works its items one at a time, in the order they entered it, with at most one agent at work on the step. An item that waits has no agent yet; a problem on an item blocks the queue until the user resolves it |
| `steps.<step>.prompt` | `agent` step, required, at most 8000 chars |
| `steps.<step>.system_prompt` | `agent` step, optional, at most 8000 chars: static text appended to the system prompt of the step agent. Put stable rules here and only the per-item data in `prompt`. No `{{name}}` placeholder: it is a spec error, use `prompt` for variable data. A watch step has none. A parked agent serves only a step with the same text; a reload that changes it releases parked agents |
| `steps.<step>.workdir` | `item` (default): the worktree of the item on its branch; `none`: an empty folder |
| `steps.<step>.status_source` | `watch` step, required: the name of a status source that is approved and enabled for the workspace that starts the pipeline. A `watch` step has no `prompt` or `agent`; an `agent` step has no `status_source` |
| `steps.<step>.on` | optional map from a verdict to a target |
| `steps.<step>.on.verified` | target |
| `steps.<step>.on.partial` | target |
| `steps.<step>.on.failed` | target |
| `steps.<step>.max_attempts` | default 2, 1 to 20: how many times an item may enter this step |
| `steps.<step>.on_exhausted` | default `escalate`: where the item goes when the attempts are used up. `escalate`, `skip` or a step; not `done` (only the arbiter can finish an item by hand, with resolve done, which is refused when it would reach a numeric goal while other items are in progress) |
| `checks` | optional: a map of check name to check, at most 5. A check shows live values of a status source as extra columns of the pipeline panel for every item in some steps. It only displays: it never moves an item and never tells the arbiter. A name is `[a-z0-9-]`, 1 to 40 chars |
| `checks.<check>.source` | required: the name of a status source that is approved and enabled for the workspace that starts the pipeline. Only a name: a spec never holds a command line |
| `checks.<check>.id` | required: the id the status source is asked for. Placeholders: `{{item.id}}`, `{{item.slug}}`, `{{pid}}`, `{{ref}}` (the external id of the item, see a watch step; the check starts once the item has one). The id must pass the `idPattern` of the status source |
| `checks.<check>.every` | optional, `15s` to `1h` (like `30s`, `5m`, `1h`): at least the poll interval of the status source. The status source's own interval is used today; the value is only checked |
| `checks.<check>.steps` | optional: the check is active while an item is in one of these steps (an escalated item keeps its check); default every step |
| `checks.<check>.columns` | required, 1 to 8 columns of the pipeline panel |
| `checks.<check>.columns[].key` | required, `[a-z][a-z0-9_]`, at most 24 chars, unique in the check |
| `checks.<check>.columns[].label` | required, the column header, at most 24 chars |
| `checks.<check>.columns[].field` | required: `state`, `detail`, `step`, `progress`, `costUsd` or `fields.<key>`, a value the status source prints in its row `fields` |

## Prompt placeholders

Filled by Jarvis from the item and its history: `{{item.id}}`, `{{item.title}}`, `{{item.link}}`, `{{item.payload}}` (quoted, because item text is untrusted), `{{item.slug}}`, `{{attempt}}`, `{{max}}`, `{{branch}}`, `{{base}}`, `{{reports_dir}}`, `{{rerun}}` (how many times the arbiter started the item again after it was skipped or done, 0 the first time), `{{prev_refs}}` (the refs the item reported before such a restart, comma separated, or `none`: a step that starts external work can check it and refuse to start a second one), `{{last_report}}` (the report path of the last move), `{{ref}}` (the external id from the last move), `{{history}}` (earlier steps and verdicts).

A step agent ends its report with lines the arbiter copies into the next move. Tell the agent to write the ones the next step needs: `REPORT: <absolute path>`, `REF: <external id>`, `SIGNATURE: <short failure class>`, and for an intake agent `ITEM: <id> | <title> | <link>` or `NO MORE ITEMS`. Jarvis does not parse them, except for a spec with `auto_advance: true`: then it reads `REPORT`, `REF` and `SIGNATURE` of a clean `verified` report and moves the item itself, and that report never reaches the arbiter.

## Example

A small valid spec: three items, two at a time, a fix loop from `review` back to `code` that ends after two entries.

```yaml
# Reference: docs/PIPELINES.md
pipeline: modules
version: 1
description: Migrate each listed module, review it, and send findings back to the migration
source:
  kind: list
  items:
    - {id: auth, title: auth module}
    - {id: billing, title: billing module}
    - {id: search, title: search module}
goal: {done: all}
pool: 2
branch: "hatari/migrate-{{item.slug}}"
start: code
steps:
  code:
    agent: {name: code, model: sonnet, effort: medium}
    prompt: |
      Migrate {{item.title}} on {{branch}} (attempt {{attempt}}/{{max}}). Commit there.
      Findings to fix, if any: {{last_report}}. Never merge, never push.
      Report `REPORT: <path>` of your notes. VERDICT verified when the module is migrated.
    on: {verified: review, partial: code, failed: escalate}
    max_attempts: 2
  review:
    agent: {name: review, model: opus, effort: medium}
    prompt: |
      Review {{branch}} against main for {{item.title}}. Change no code.
      Findings to a file in {{reports_dir}}, then `REPORT: <path>`.
      VERDICT verified when there is nothing to fix, failed when there is.
    on: {verified: done, partial: review, failed: code}
    max_attempts: 2
```
