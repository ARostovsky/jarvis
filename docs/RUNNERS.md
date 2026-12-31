# Runners

A runner source is a small program that reads the state of ONE long job (a CI run, a training, a deploy, a pipeline run) and reports it as JSON. For each watched item Jarvis starts one **runner** of that runner source and shows the result in the Jobs panel above the arbiter chat. No person and no model polls the job.

This page is the contract (manifest schema 1). Field details are not repeated here: [`templates/runner-source/schema.json`](../templates/runner-source/schema.json) describes `manifest.json` (every property has a title, a description and the allowed values), and [`src/runners/runners-config.schema.json`](../src/runners/runners-config.schema.json) describes `runners.json`. Builder agents use [`templates/runner-source/SKILL.md`](../templates/runner-source/SKILL.md), a skeleton program and [examples](../templates/runner-source/examples/README.md). Jarvis is at `1`.

Contents:

- [Terms](#terms)
- [How it works](#how-it-works)
- [Modes](#modes)
- [Batch mode](#batch-mode)
- [Restart policy](#restart-policy)
- [Queue](#queue)
- [Daemon protocol](#daemon-protocol)
- [Output](#output)
- [Cancel (optional)](#cancel-optional)
- [Screenshot](#screenshot)
- [Run logs](#run-logs)
- [The Jobs, Logs and Files tabs of the detail pane](#the-jobs-logs-and-files-tabs-of-the-detail-pane)
- [The Runners dialog](#the-runners-dialog)
- [Config file runners.json](#config-file-runnersjson)
- [Where things live](#where-things-live)
- [Approval](#approval)
- [Location rules](#location-rules)
- [Security](#security)
- [Log lines](#log-lines)
- [Testing](#testing)

## Terms

- **Runner source**: an approved folder with `manifest.json` and a program. The manifest `name` equals the folder name and is also the key of the source's request queue.
- **Runner**: one process, or one oneshot schedule, of a runner source for one item id in one workspace. A runner serves exactly one item; the exception is a batch runner source, whose one program run per sweep serves every due item at once.
- **runnerId**: `sha256(ws NUL source NUL itemId)`, first 16 hex characters. Stable across restarts, unique per workspace, safe as a folder name. It shows in `GET /api/runners`, `watch_runners`, `runners_status`, the `[runners]` message and the log lines. `cancel_runner` and the UI address a runner by it.
- **label**: the optional manifest `label` is display-only.
  - The Runners dialog rows and headers, the approval card and the Jobs panel show it instead of the `name`.
  - The `name` stays the id everywhere: folder, approvals, run logs, `runnerId`. The tooltip of a labelled row carries the id.
  - The Runners dialog edits it on the Settings tab. `PATCH /api/runner-sources/config` rewrites `manifest.json` atomically and re-pins the approval at the new hash.
  - An approved source stays approved, an unapproved folder stays unapproved. A source that changed out of band is refused.

## How it works

![The Runners dialog: three sources, GitHub PRs selected with its running count, the Jobs tab with the inline Cancel confirm](screenshots/runners-dialog.png)

1. The user approves the folder once, in the UI. Approval pins the exact files by hash.
2. The arbiter calls `watch_runners {source, ids}`. The server starts one runner per id (at most `maxIds` per workspace; a batch runner source runs one program run per sweep for every due id and parses one row per id out of its output) and returns the rows with `id`, `runnerId` and `state`, plus a `stale` reason when the source cannot run.
3. The server validates every status object and shows it in the Jobs panel.
4. The arbiter hears of state changes in one batched `[runners]` message per poll round of a source, never one LLM turn per poll. `notify` in the manifest filters which changes reach it. The message quotes every value and caps at 25 changes and 6000 characters.
5. Exception: an id a pipeline item waits on at an `arbiter: false` watch step. The server moves the item itself, so its changes wake nobody and are left out of the message. Every other id, one the arbiter watches through `watch_runners` included, is batched as usual.
6. Tradeoff: when the arbiter watches an id itself and a pipeline item later binds it, the arbiter hears nothing about that id while the item waits.
7. A pipeline step of kind `watch` or a [check](PIPELINES.md#watch-steps-and-checks) can use a runner source. Nothing lets a pipeline approve one.

![The Jobs panel a runner source feeds: the wide board with the run id first, the failed harness run red with its cause inline, five running with live times and spends, three done dim, the header chips 1 failed, 5 running, 3 done](screenshots/jobs-panel.png)

## Modes

Set `mode` in the manifest. The program is invoked as `command` plus `args`, with `{id}` (exactly once) replaced by the item id. argv only, no shell. cwd is the runner source folder unless `cwd` says otherwise. `args` may be left out; `{id}` is then the whole argument list. A batch runner source instead takes the whole entry `{ids}` in place of `{id}`: see [Batch mode](#batch-mode).

- **oneshot.** On each tick of its poll period (`pollS`) the runner asks the source's queue for a turn. On its turn the server starts the program, which prints one JSON object and exits. `timeoutS` kills it.
- `slow_fields` (oneshot only) names row fields that a slower run refreshes: the same argv plus `--fields <names>`, rows with `id` and only those fields. The interval per field is `"30m"`, `"90s"`, `"1h"`, or null or true for the default 30 minutes, clamped to the slow-field limits of `runners.json`.
- **daemon.** The program is started once per item and keeps running. It writes its status object to the file named by `JARVIS_RUNNER_STATUS_FILE` (write a temp file, then rename). It fetches fresh data when it gets `SIGUSR1`.

Exit code and output rules:

- A non-zero exit, a timeout, or output that is not one JSON object fails the run.
- The error is the last stderr line, capped at 300 characters.
- Failed runs back off 1x, 2x, 4x the poll period, at most `limits.backoffMaxS` but never less than one poll period.

## Batch mode

`batch: true` in the manifest (oneshot only) turns the per-item calls into one program run per **sweep** that covers every due item at once. Set it when one call can read many items in one go (one API page, one directory listing) and per-id calls only multiply load.

- `args` holds the whole entry `{ids}` exactly once and no `{id}` anywhere (`env.set` included): the sweep replaces that entry with every due item id, one argv entry each. The output is one JSON object with one row per asked id, validated like any output; each row applies to its own item.
- `batchPollS` paces the sweep in seconds, the poll period of a batch source; left out it is the manifest `pollS`. Both clamp to the same `limits` (`minPollS`..`maxPollS`) and the same precedence applies: the row override, then the source override ("Poll every"), then the manifest value.
- The sweep counts as one process (`limits.maxProcesses`) and one turn of the source's queue; a failed sweep fails every due id with the same error and backs off like a failed poll.
- Everything else is unchanged: `watch_runners`, `maxIds`, the runnerId per item, the Jobs panel rows (one per id), `notify`, `[runners]` messages, run logs per item, `cancel` (still one item per call, `{id}` in its args) and the single-id mode of a source without `batch`.

## Restart policy

Only with `mode: daemon`; `restart_policy` is `kill_on_stop` (default) or `survive`.

- `kill_on_stop`: when Jarvis stops, `SIGTERM` goes to the process group, `SIGKILL` after `limits.killGraceS`. When Jarvis starts, every runner that is not finished is started again.
- `survive`: the daemon keeps running when Jarvis stops. On start Jarvis re-attaches when the pid file holds a live pid that is the process Jarvis recorded at spawn (same start time); otherwise it removes the pid file and starts a new one. There is never a second copy.
- An exit of a daemon restarts it with backoff (1x, 2x, 4x the poll period). After a daemon ran four poll periods, the backoff starts at 1x again.
- A finished runner, `clear_runners`, a removed workspace, a disabled or changed source stops its daemon whatever the policy.

## Queue

- One request queue per runner source, keyed by its name and shared by all runners of that source in all workspaces. All `github-prs` runners share one queue, so one API is not flooded.
- The queue lets one request through per tick (`queueTickS`). A runner that already waits is not queued again.
- A turn is a oneshot run, a daemon start or a daemon signal. A oneshot turn is a `fast` or `slow` run.
- `limits.maxProcesses` caps oneshot processes at once, `limits.maxDaemons` caps daemons.
- Precedence of a queue tick set at several levels: Runners dialog override > `queues.<name>.tickS` in `runners.json` > manifest `queueTickS` > `defaults.queueTickS` in `runners.json`. `limits` always clamp.
- Precedence of a poll period: the runner's own row override (`pollSOverride`, set with `POST /api/runners`; no dialog field edits it) > the source override ("Poll every" in the Runners dialog, shared by every workspace) > manifest `pollS`.
- The Runners dialog writes only `$DATA/runner-settings.json`, plus `manifest.json` for a label edit. It never writes `runners.json`.

## Daemon protocol

- State per runner: `paths.stateDir/<runnerId>/{pid,proc.json,lock,status.json,stderr.log}` (default `$DATA/runners`).
- The daemon runs in its own process group. stdout and stderr go to `stderr.log`, cut to its newest half at `limits.maxLogBytes` on every tick.
- An `O_EXCL` `lock` file is held until the pid file is written, so two starts cannot overlap. A lock older than 10 s is a crash leftover and is taken over.
- `proc.json` records the pid, its start time, the argv, the source and the workspace at spawn.
- Env: `JARVIS_RUNNER_SCHEMA=1`, `JARVIS_RUNNER_ID` (the item id), `JARVIS_RUNNER_STATUS_FILE`.
- Each tick the server reads the status file (a file read, never queued) and validates it like oneshot output. A status file over `limits.maxOutputBytes` is refused unread.
- Each tick also asks the queue for a `signal` turn. On dispatch the server sends `SIGUSR1`, only if the pid still passes the pid check.
- The first signal waits until a status file exists: a daemon must install its SIGUSR1 handler before its first status write, and the default action would end it.
- No fresh write within `max(timeoutS, 3 x pollS)` after the signal marks the row stale. No status file within the same time after the start marks it stale too.
- Pid check: `kill(pid, 0)` succeeds and the start time in `/proc/<pid>/stat` equals the one in `proc.json`. The cmdline is not compared, so a shebang script or a changed process title works.
- A reused pid or a foreign process is never adopted or killed, and a pid file of a live daemon that did not die is kept.
- A stop of a source also finds daemons of the last server life by their `proc.json`, with no manifest needed.

## Output

One JSON object (oneshot: stdout, exit 0; daemon: the status file):

```json
{"schema": 1, "checked": "2026-11-25T14:05:12Z", "rows": [{"id": "run-42", "label": "nightly-train", "state": "running", "step": "evaluate", "progress": {"done": 3, "total": 7}, "link": "https://dashboard.example/runs/run-42"}]}
```

- `schema` (integer, required) is the output version; a higher one fails the run.
- `error` and `errorKind` (`auth`, `network`, `other`) report a failure the program caught itself; such an output fails the run.
- Every row needs a string `id`. A row the call did not ask for is dropped with a warning.
- `state` is `queued`, `running`, `waiting` (needs a person), `done`, `failed`, `stopped` or `unknown`. A missing or unknown state shows as `unknown` with a warning. Terminal: `done`, `failed`, `stopped`.
- Optional row fields: `label`, `detail`, `step`, `progress {done, total?}`, `startedAt`, `finishedAt`, `link` (http or https only), `costUsd` (the `cost` key of `slow_fields`), `error`, and `fields` (flat key/value cells shown as extra Jobs columns and read by pipeline checks: at most 20 keys matching `[a-z][a-z0-9_]{0,23}`, values string up to 200 chars, finite number or boolean).
- The server validates at this boundary: string caps, unknown `state` becomes `unknown`, a bad `link` is dropped, numbers are finite. An absent field is never filled in. Unknown fields are ignored. Adding an optional field is not a version change.
- Output is untrusted: the UI shows it as text, the arbiter sees it only in a marked `[runners]` block. It is written to the event log, so never print secrets.

## Cancel (optional)

The manifest member `cancel {command?, args}` (`{id}` once) cancels one job; `command` left out uses the main command.

- It runs only on request: `cancel_runner {source, runnerId}` or the Cancel button (`POST /api/runners/cancel`), for the item of that runner only, bypassing the queue.
- It is refused when the source has no `cancel`, is not approved or enabled, the runnerId is not of that source and workspace, or the job already ended.
- Output: `{"schema": 1, "id": "run-42", "ok": true, "state": "stopped"}`.
- Jarvis then logs `runner_cancel_requested` and polls the runner at once.

## Screenshot

- The optional manifest `screenshot` is the relative path of a png, webp or jpg file inside the runner source folder. It is only displayed, never run: the Runners dialog Settings tab shows it under Facts as a thumbnail that opens the full image in a new tab (`GET /api/runner-sources/screenshot`).
- A valid screenshot is a plain file (no symlink on the path), not used by `command` or `args`, at most the folder size limit, with content that matches its extension.
- An invalid screenshot never invalidates the runner source: it is dropped with a warning.
- `manifest.json` is hashed without its `screenshot` member; the picture file itself is hashed like any file. An oversize picture is hashed but does not count against the folder size limit.

## Run logs

Every job keeps a log of its run: one run is one job (one `runnerId`) from the moment Jarvis starts watching it until its row ends (`done`, `failed`, `stopped`) or is unwatched.

- A server start closes the runs that were open when it stopped (ended unknown): a job that still runs continues in a new run, and no run stays "running" forever after a crash.
- Storage: `paths.stateDir/<runner source name>/runs/`, one `<runId>.log` per run (the run id is `<job id>-<start time>`, sanitised) plus `index.json` (the runs, newest first). A source named like a daemon state folder (16 hex characters) gets no logs.
- Lines, each `HH:MM:SS` plus the text, local time:
  - the job start;
  - the settings (`poll every 30 s, timeout 60 s`);
  - per oneshot tick the redacted argv;
  - the answer row of that job (pretty, at most 40 lines);
  - each stderr line;
  - the outcome: `tick ok, state <state>`, `tick failed: <error>` or `tick skipped: the request was dropped, the next poll asks again`;
  - state changes, cancel requests, and the end (`job ended: <state>`).
- A daemon's stderr lines and status changes go to the current run too.
- Redaction: every line is cleaned before it is written.
  - The runner's own env values (`env.set` and the passed values, at least 6 characters, with the `{id}` forms masked per job id too) become `••••`.
  - The common secret shapes become `••••`: values of `token`, `secret`, `password`, `passwd`, `api_key`, `Authorization` keys, `Bearer` tokens, `ghp_`-style GitHub tokens, `sk-` keys and `xox` keys.
  - Still, never print secrets you do not want in a local file.
- Limits: at most 256 KB per run file (older lines are dropped with a marker line), and per runner source at most the Keep logs count of runs (10, 50 or 200) and 5 MB in total. The oldest runs go first, pruned after each run ends and at server start.

## The Jobs, Logs and Files tabs of the detail pane

- **Jobs** (workspace scope only): the jobs of this workspace from this runner source, sections "Running now" and "Recent finished" (the last 4).
  - The "Running now" count covers the running and queued jobs, the same set the row chip and the Jobs tab badge count; a waiting job lists under the heading with the word that says it waits.
  - A row's sub line carries its stamp (a live job its start, a finished one its end and span, a queued one only its place in the queue, never a start stamp) and, when the row has them, its progress (`done/total`) and its spend.
  - A live row of a source that can cancel has **Cancel job**: the row asks "Stop <id> at the source?" inline (Keep or Cancel job, never a dialog).
  - "Open log" shows the log of the job's newest run.
  - The rows of the Jobs panel are read only: no cancel button, no tick field. The panel only lists the jobs of every runner of the workspace behind the `Runner` filter of its header.
- **Logs** (both scopes): the run history of the runner source, one row per run (Run, State, When). A click opens the log inside the tab: "Back to runs" returns to the list, the search highlights its matches, "Follow tail" appends the new lines of a live run every 2 s, "Copy" and "Download" save the whole file.
- **Files** (both scopes): the files of the runner source in the shared code viewer (one tab per file, line numbers, "Shown up to 400 lines" for a truncated file), filling the remaining pane height of the detail.

## The Runners dialog

The Settings menu opens the global dialog (subtitle "All workspaces"); the **Runners** tab of Workspace setup opens the same view for one workspace (subtitle "Workspace <name>").

- The left list holds one row per runner source with its state chip; the right pane shows the detail of the selected one.
- The footer follows the shared save-footer rule: one **Close** while nothing changed, **Cancel** and **Save & Close** once a row holds changes. Save & Close applies every changed row at once and then closes the dialog; a changed row shows a fill and an Undo link until then.
- The Settings tab follows the Connections dialog pattern:
  - the sections (Runner settings, Facts) hold their bold title and muted caption in a left column;
  - every row is one grid with a plain 140 px label column, the field on the same line and a thin divider;
  - the seconds fields (Poll every, Queue tick) are uniform 84 px boxes with the muted unit "s" inside at their left and one-click preset chips right of them;
  - the Label and Keep logs rows sit in the same grid;
  - a seconds box showing its placeholder (no override yet) hides the unit, so the two never smear.
- An invalid number shows its plain-word rule in the row's second line and keeps Save & Close off; a blocked Save & Close renders in a clearly disabled style.
- The Poll every rule quotes the `limits` (`minPollS`..`maxPollS`) of `runners.json`, the same bounds the server enforces.
- The Facts render as standard rows of the same grid and value style; the Approved row carries the exact stamp (DD-MM-YYYY HH:mm), not a relative age.
- The list: the rows that run first, alphabetical, then the lower sublist. In workspace scope "Not running here" holds disabled here, disabled everywhere, failed and not approved rows, all in grey. In global scope "Disabled everywhere" holds exactly the sources turned off everywhere.
- **Enabled in this workspace** (workspace scope): the switch of the workspace list. Each workspace keeps its own setting; no choice means all approved ones. While the source is turned off everywhere the switch is held and keeps its value.
- **Disabled everywhere** (global scope): one switch per runner source, stored in `runner-settings.json`. While it is on the source does not run or start in any workspace, whatever each workspace says; the workspace settings are kept unchanged and take effect again once it is turned off.
- **Poll every**: how often Jarvis asks the source, in seconds, the same in every workspace. Empty or the manifest value resets the override.
- **Keep logs**: how many runs of the source keep their log, oldest dropped: 10, 50 (the default) or 200, capped at 256 KB per run and 5 MB per runner source.
- **Queue tick** (global scope only): the pause between two requests of the source, server-wide.
- Approve sits in the detail pane and stays off until the files are shown; a changed source needs approval again (the detail shows the new files with a warning).

## Config file runners.json

- Location: `$XDG_DATA_HOME/jarvis/runners.json` (`$DATA`, default `~/.local/share/jarvis`). Read once at server start; changes need a restart.
- Missing: Jarvis writes the must-have settings with defaults ([`runners.example.json`](../templates/runner-source/runners.example.json)), logs `runners config: created <path> with defaults` and starts.
- Must-have: `version`, `enabled`, `paths.sourcesDir`, `limits.maxProcesses`. Missing or invalid: the server prints a plain message and exits with code 1 before it listens. `enabled: false` turns the feature off (nothing is spawned).
- Optional (everything else: `limits`, `defaults`, `queues`, `log`, `paths.stateDir`): invalid gives one warning line, the default is used. An unknown key is a warning that names it.
- Tests write a config with low limits into their throwaway data dir; there are no runner env flags.

## Where things live

| Path | What |
|---|---|
| `paths.sourcesDir` (example `~/.config/jarvis/runner-sources/`) | Installed runner sources, one folder per name; a copied folder needs approval on each machine |
| `$DATA/runner-sources.json` | Approvals `{name: {sha256, approvedAt, files, manifestVersion}}` |
| `$DATA/runner-source-staging/<name>-<hash16>/` | Snapshot of a proposal |
| `$DATA/runner-source-old/<name>-<date>/` | Version a newer approval replaced (numbered when one day holds several) |
| `$DATA/runner-settings.json` | Per runner source: the queue tick override, the poll period override, the Keep logs count and the global enabled flag |
| `paths.stateDir/<runnerId>/` (default `$DATA/runners`) | Daemon state |
| `paths.stateDir/<name>/runs/` | Run logs of runner source `<name>`: `<runId>.log` plus `index.json` |

## Approval

- Folder hash: sha256 over the sorted `path NUL size NUL sha256(file)` of every file. Only regular files and folders: no symlinks, no `.venv` or `node_modules`, file count and size capped by `limits`.
- `__pycache__` folders and `.pyc` files are skipped, never hashed or listed: a Python bytecode cache written after the approval must not void it. A command or args entry that resolves to one is refused: approved code must always be what the hash pinned.
- Dependencies come from a tool cache, e.g. `uv run --with <pkg>==<version>`.
- The arbiter calls `propose_runner_source {name, dir, report}`; Jarvis snapshots the draft into staging and the card shows manifest, files, hashes, `needs`, `env`, `cwd` warnings and the `runner-check` report.
- Only the user approves, in the UI (Settings, **Runners…**); no tool approves or installs. Approve stays off until the files are on screen.
- A hand-placed folder shows as `not approved`; APPROVE pins it as it is (a folder that changed since answers 409).
- Before every spawn and re-attach the server hashes the folder again. On a mismatch the source stops, rows go stale ("runner source files changed, approve again") and the arbiter is told once.
- Which approved runner sources a workspace may use: the **Runners** tab of Workspace setup. No choice means all.
- The card says: "Runs every N s with your rights, outside any sandbox."

## Location rules

After `realpath`, the server refuses to install, approve or run a runner source when:

- its folder or a relative `command` file is inside a notes folder, a workspace project folder, `$DATA/worktrees` or `$DATA/workspaces`;
- its `cwd` is a notes folder, a worktree or inside `$DATA`;
- an `args` entry breaks the same rules (absolute paths are checked; a relative one that leaves the folder is refused; the part after `=` in `--opt=/abs` is checked);
- an `env.set` value that is an absolute path is inside a barred folder.

A `cwd` inside a project folder is allowed only with a red warning on the card.

## Security

- The program is deterministic and read-only: no LLM call, no `claude` process (a `claude` command is refused), no change to the job. Only the cancel command, on explicit request, may change it.
- Env: a minimal base (`PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TZ`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `SSL_CERT_FILE`, `HTTPS_PROXY`, `NO_PROXY`), the `env.pass` names, `env.set`.
- `env.pass` refuses names starting with `ANTHROPIC_` or `CLAUDE`.
- `env.set` refuses names starting with `ANTHROPIC_` or `CLAUDE`, and loader and interpreter variables: `PATH`, `PYTHONPATH`, `PYTHONHOME`, `NODE_OPTIONS`, `NODE_PATH`, `PERL5LIB`, `RUBYLIB`, `BASH_ENV`, `LD_AUDIT`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, every `LD_*` and `DYLD_*`.
- Interpreters and libraries are trusted like any program on `PATH` and are not pinned. Any process of the user can write the folders; pinning catches mistakes and prompt-steered edits at the next spawn, not a hostile local process.

## Log lines

Every queue event is one line in `$DATA/server.log` (switch `log.dispatch`, default on): `runner enqueue`, `skip-duplicate`, `drop`, `tick`, `dispatch` (with `wait_ms` and argv), `exit` (`code`, `duration_ms`, `error`), `timeout`, `signal`, `start`, `reattach`, `cancel`.

- Example: `runner dispatch type=github-prs runner=3f9a0c1d2e4b5a69 kind=fast wait_ms=1840 argv=[...]`.
- Env is never logged.
- argv entries that may hold a secret are written as `***`: `env.pass` values, an entry that starts with a hidden-argument prefix, and the entry after a bare prefix flag. The default prefixes are `--token`, `--password`, `--secret`, `--key`; `log.redactArgPrefixes` in `runners.json` changes them.

## Testing

```bash
node bin/jarvis.mjs runner-check <folder> <id>
```

One id only. It validates the manifest and runs the program once as the server would: a oneshot run (also a slow run when the manifest has `slow_fields`), or, for mode `daemon`, one daemon start in its own process group whose status file is read once before the group is killed. It validates the output and prints rows, warnings and the folder hash. With `cancel` it prints the argv it would run and never runs it.
