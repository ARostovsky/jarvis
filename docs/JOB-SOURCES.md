# Job sources

A job source is a small program that reads the state of long jobs (CI runs, training, deploys, pipeline runs) and prints it as JSON. Jarvis runs it on an interval and shows the result in a panel above the arbiter chat. No person and no model polls the job.

This page is the contract (schema v1). `templates/job-source/SKILL.md` repeats the contract for builder agents: change both together. A ready skeleton and an agent skill that builds job sources are in [`templates/job-source/`](../templates/job-source/).

## Contents

- [How it works](#how-it-works)
- [Invocation](#invocation)
- [Output](#output)
- [Manifest](#manifest)
- [Run modes: fast and slow](#run-modes-fast-and-slow)
- [Cancel (optional)](#cancel-optional)
- [Where job sources live](#where-job-sources-live)
- [Approval](#approval)
- [Location rules](#location-rules)
- [Security limits](#security-limits)
- [Examples](#examples)

## How it works

1. A job source is a folder with `manifest.json` and a program.
2. The user approves the folder once, in the Jarvis UI. Approval pins the exact files by hash.
3. The arbiter passes job ids to the server (`watch_jobs`). The server runs the job source on the manifest interval with those ids.
4. The server validates the output and shows it in the Jobs panel. The arbiter is told about state changes in one batched `[jobs]` message per poll, never one LLM turn per poll.
5. A pipeline step of kind `watch` can wait on a job source id: the step before it reports the id, the arbiter passes it on, and the pipeline starts only when the job source is approved and enabled for the workspace. The final status of that id is sent to the arbiter whatever `notify` says, with a suggested verdict, and the arbiter advances the item. Nothing here lets a pipeline approve a job source.

## Invocation

- The server runs `manifest.command` plus `manifest.args` with the template filled in. `{ids}` expands to one argv entry per id (one call for all ids). `{id}` means one call per id, at most 4 in parallel. There is no shell, only argv.
- cwd: the job source folder, unless the manifest sets `cwd` (see [Location rules](#location-rules)).
- Env: a minimal base (`PATH`, `HOME`, `USER`, `LANG`, `LC_*`, `TZ`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `SSL_CERT_FILE`, `HTTPS_PROXY`, `NO_PROXY`), plus the names in `env.pass`, plus `env.set`, plus `JARVIS_STATUS_SCHEMA=1`. No other server env (no `ANTHROPIC_*`) reaches the job source.
- Timeout `timeoutS`: the child is killed after that.
- Deterministic and read-only. The status calls (fast and slow) only read job state: no LLM call, no agent, no `claude` process. They never start, stop, retry or change a job, and never log in. The only exception is the optional [cancel command](#cancel-optional), which runs on an explicit request only. The approval card states this. The server refuses a manifest whose command is a `claude` binary or has a `command` entry named `claude` (best-effort check; `args` are not checked). The rest is a contract rule Jarvis cannot enforce.

## Output

One JSON object on stdout, exit code 0:

```json
{
  "schema": 1,
  "checked": "2026-11-25T14:05:12Z",
  "rows": [
    {
      "id": "run-42",
      "label": "nightly-train",
      "state": "running",
      "detail": "running",
      "step": "evaluate",
      "progress": { "done": 3, "total": 7 },
      "startedAt": "2026-11-25T08:12:40Z",
      "finishedAt": null,
      "link": "https://dashboard.example/runs/run-42",
      "costUsd": null,
      "error": null
    }
  ]
}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `schema` (top) | integer | yes | Schema major version. Jarvis knows `1`; a higher one fails the poll with "job source speaks schema N, Jarvis knows 1" |
| `checked` (top) | ISO 8601 | no | When the job source read the source; the server time is used when missing |
| `error` (top) | string | no | Whole-poll failure the job source caught itself (auth, network); `rows` may then be empty |
| `errorKind` (top) | `auth`, `network` or `other` | no | The UI then shows the manifest's `needs` hint |
| `id` | string | yes | One of the ids asked for; other rows are dropped |
| `label` | string | no | Name from the source; the `watch_jobs` label wins in the UI |
| `state` | enum | yes | `queued`, `running`, `waiting` (needs a person or an outside event), `done`, `failed`, `stopped`, `unknown`. Terminal: `done`, `failed`, `stopped` |
| `detail` | string | no | Short raw status or reason, e.g. `completed (failed: evaluate)` |
| `step` | string | no | Current step or stage |
| `progress` | `{done, total?}` | no | Steps, percent (`37/100`) or any count |
| `startedAt`, `finishedAt` | ISO 8601 or null | no | The UI computes durations; a job source never prints a ticking duration |
| `link` | string | no | http(s) only; makes the id a link |
| `costUsd` | number or null | no | Slow field by convention (`slow_fields: {"cost": ...}`; `cost` means `costUsd`). Shown with its fetch time (`$12.40 (as of 14:05)`). Not rendered when the job source has no such field or has not returned it yet |
| `error` | string | no | Per-row failure (unknown id, not found) |
| `fields` | object | no | Free key/value cells for the columns of a pipeline [check](PIPELINES.md#checks). Flat: at most 20 keys, a key matches `[a-z][a-z0-9_]{0,23}`, a value is a string (at most 200 chars), a finite number or true/false. A bad key or value is dropped with a warning. Not a slow field. The Jobs panel does not show it |

Rules:

- A pipeline check polls a job source like a watch does and shows `fields` and the standard fields as columns; it needs no change in the manifest. A job source used for checks gets one id per item, so set `maxIds` high enough and keep `idPattern` as strict as the ids are.
- Unknown fields are ignored. An absent field is never filled in or guessed.
- In a slow run, a field outside `--fields` is dropped. In a fast run, fields listed in `slow_fields` are dropped the same way.
- Adding an optional field is not a version change. Removing or renaming a field, adding a required one, or changing the meaning of `state` makes a new major version; Jarvis then reads the old one for at least one release.
- A non-zero exit, a timeout or stdout that is not one JSON object fails the poll. The error is the last stderr line, capped at 300 characters. Failed polls back off: 1x, 2x, 4x the interval, up to 5 minutes.
- The server validates every value at this trust boundary: string caps (200, and 300 for `detail` and `error`), an unknown `state` becomes `unknown`, a bad `link` is dropped, numbers must be finite, at most 200 rows.
- Job source output is untrusted. The UI shows it only as text. It reaches the arbiter only inside a marked, indented `[jobs]` block. It is written to the event log, so a job source must never print secrets.

## Manifest

`manifest.json`, schema v1:

```json
{
  "schema": 1,
  "name": "example",
  "kind": "jobs",
  "description": "Example jobs: state, step and progress, cost refreshed slowly",
  "command": ["python3", "job_source_example.py"],
  "args": ["{ids}"],
  "cwd": null,
  "pollS": 60,
  "timeoutS": 60,
  "slow_fields": { "cost": "30m" },
  "idPattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
  "maxIds": 50,
  "env": { "pass": [], "set": {} },
  "needs": [],
  "notify": "any",
  "cancel": { "args": ["--cancel", "{id}"] }
}
```

| Field | Default | Meaning |
|---|---|---|
| `schema` | `1` | Manifest format version, a positive integer; missing reads as 1; keep it explicit. Jarvis is at `1`. A newer one is refused (update Jarvis); an older one Jarvis still reads warns with the changes since it, in `job-source-check`, on the approval card and in the dialog (an approved one keeps running and shows a note in the Jobs panel). Jarvis never rewrites the file: migrate by hand with [FORMAT-CHANGES.md](FORMAT-CHANGES.md). The approval record keeps the version it was approved with. Adding an optional manifest field is not a bump. Not the `schema` of the output below. |
| `name` | required | `^[a-z0-9][a-z0-9-]{0,39}$`, equals the folder name |
| `kind` | `jobs` | `jobs` (this page) or `metrics` (a metric source: numbers with history, see [METRIC-SOURCES.md](METRIC-SOURCES.md); it has no ids and `watch_jobs` refuses it). Any other value is refused |
| `description` | required | One line, shown to the user and in `list_job_sources` |
| `command` | required | argv. A relative entry is a file in the job source folder (hashed); other entries come from `PATH` |
| `args` | `["{ids}"]` | Template with exactly one of `{ids}` or `{id}` |
| `cwd` | job source folder | See [Location rules](#location-rules) |
| `pollS` | `60` | Fast poll interval in seconds, clamped to 15..3600 |
| `slow_fields` | none | Map of row field to refresh interval, e.g. `{"cost": "30m"}`. Key: a row field name (`cost` means `costUsd`). Value: `15m` to `60m`, clamped; `null` or `true` means the default `30m` |
| `timeoutS` | `60` | Clamped to 5..300 |
| `idPattern` | `^[A-Za-z0-9][A-Za-z0-9._:/@#=+-]{0,199}$` | Can only narrow the default: an id never starts with `-` and never holds whitespace |
| `maxIds` | `50` | Per workspace and job source, clamped to 1..200 |
| `env.pass`, `env.set` | none | Names passed through from the server env; fixed values. `set` values are shown in the approval card, so no secrets. Refused in both: `ANTHROPIC_*` and `CLAUDE*`. Also refused in `set`: `PATH`, `PYTHONPATH`, `NODE_OPTIONS`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `NODE_PATH`, `PYTHONHOME`, `PERL5LIB`, `RUBYLIB`, `BASH_ENV`, `LD_AUDIT`, `LD_*`, `DYLD_*` |
| `needs` | none | Human prerequisites (VPN, a login), shown with errors |
| `notify` | `any` | When the arbiter is told, batched per poll: `any` (every job state change), `terminal` (only `done`, `failed`, `stopped`), `failed` (only `failed`), `none` |
| `cancel` | none | Optional `{command?, args}`: the call that cancels one job, see [Cancel (optional)](#cancel-optional). `args` must hold `{id}` exactly once; `{ids}` is refused. `command` defaults to `command` above and follows the same rules (never `claude`, location rules) |
| `screenshot` | none | Optional relative path of an image in the job source folder (`screenshot.png`; png, webp or jpg, at most 1 MB, no `..`, no absolute path, no symlink). Shown in the Job sources dialog, never run. The `screenshot` member is not part of the approval hash, but the picture file is like any other file: changing it after approval needs a re-approval. An invalid value is ignored with a warning |

A manifest holds no values of one user in the code: URLs, project names and namespaces go to `env.set`, logic goes to the program.

## Run modes: fast and slow

- The **fast** run happens every `pollS`. It returns every field except the `slow_fields`.
- The **slow** run happens on the `slow_fields` interval. It uses the same argv with `--fields <names>` appended (e.g. `--fields cost`) and returns rows with `id` and only those fields. Same env, cwd, timeout and rules.
- The server merges slow values into the rows by id and stores the fetch time next to each value.
- A job source without `slow_fields` is never run in slow mode and needs no `--fields` support.
- Both modes are deterministic and read-only. Neither costs tokens.

## Cancel (optional)

A job source may also cancel a job. Leave `cancel` out when the source cannot cancel, or when nobody should cancel from Jarvis: a manifest without it behaves as before.

- **When it runs.** Only on an explicit request: the arbiter's `cancel_job {source, id}` tool (its description says: only when the user asks or a pipeline rule requires it). Never in a poll, never automatically, and never by `job-source-check`, which only validates the member and prints the argv it would run.
- **Invocation.** `cancel.command` (default: `command`) plus `cancel.args` with `{id}` filled in, one call per id. Same env (with `{id}` filled in `env.set`), cwd and `timeoutS` as a status call. argv only, no shell.
- **Refused, nothing runs:** a job source without `cancel`; one that is not approved, changed since approval or not enabled for the workspace; an id its `idPattern` does not accept.
- **Output.** One JSON object on stdout, exit code 0: `{"schema": 1, "id": "run-42", "ok": true, "state": "stopped"}`. `ok` is required (`true` or `false`), `id` must be the asked id, `state` (the state right after the call) and `error` (a reason when `ok` is false) are optional. A non-zero exit, a timeout or stdout that is not such an object is a failure; the error is the last stderr line.
- **After it.** Jarvis logs a `job_cancel_requested` event `{source, id, ok, state?, error?}` and polls that job source right away, so the row shows the new state (`stopped` once the source reports it). The arbiter hears of the change through the usual `[jobs]` message.
- The cancel member is part of `manifest.json` and so of the approval hash; the approval card shows "Can cancel jobs" with the argv. Adding it to an approved job source needs a new approval. It is an optional field: no format version change.

## Where job sources live

| Path | What |
|---|---|
| `$JARVIS_JOB_SOURCES_DIR`, default `$XDG_CONFIG_HOME/jarvis/job-sources/` | Installed job sources, one folder per name. Shareable (dotfiles); a copied folder needs approval on each machine |
| `$DATA/job-sources.json` | Approvals: `{name: {sha256, approvedAt, files: [{path, size, sha256}]}}` |
| `$DATA/job-source-staging/<name>-<hash16>/` | Snapshot of a proposal: the user approves exactly what will run |
| `$DATA/job-source-old/<name>-<date>/` | The version a newer approval replaced |

`$DATA` is `$XDG_DATA_HOME/jarvis` (default `~/.local/share/jarvis`).

Job sources were called status providers before. Older setups keep working: Jarvis reads `$XDG_CONFIG_HOME/jarvis/status-providers/` next to `job-sources/`, the union of both (on a name clash `job-sources/` wins; nothing is moved or copied, new installs go to `job-sources/`; rename or empty the old folder when you like; not read when `JARVIS_JOB_SOURCES_DIR` or `JARVIS_PROVIDERS_DIR` is set), and `JARVIS_PROVIDERS_DIR` is read when `JARVIS_JOB_SOURCES_DIR` is unset. At start Jarvis renames its own old state files in `$DATA` (`providers.json`, `provider-staging/`, `provider-old/`) to the names above. Old workspaces, event logs and job rows with the old field names are read as before. In the notes folder the arbiter reads `job-sources.md`, or `status-providers.md` when only that exists.

## Approval

- Folder hash: sha256 over the sorted `path NUL size NUL sha256(file)` of every file. Only regular files and folders are allowed: no symlinks, at most 50 files and 1 MB in total, no `.venv`, `node_modules` or `__pycache__`. Dependencies come from a tool cache, e.g. `uv run --with <pkg>==<version>`.
- Approval by proposal: the arbiter calls `propose_job_source`. Jarvis copies the draft into staging and hashes the copy. The card shows the manifest, the files with sizes and hashes, the script text, `needs`, `env`, `cwd` warnings and the `job-source-check` report. APPROVE installs the snapshot; an older version moves to `job-source-old/`. REJECT drops the snapshot, and the optional reason goes to the arbiter.
- The gear (Settings) button shows an amber dot and the number of proposals waiting for approval in its tooltip; its `Job sources…` entry opens the dialog that lists them. The approval card loads the job source's files first, and Approve stays off until they are on screen; the same holds for APPROVE in the dialog (FILES button). Unsaved checkboxes in the per-workspace choice survive a refresh, and ticking every box saves an empty list (all approved job sources).
- A hand-placed folder shows in the Job sources dialog as `not approved`. Its APPROVE button pins the folder as it is at that moment (the hash it listed; a folder that changed since answers 409). The details card (manifest, files, hashes, `job-source-check` report) exists for proposals.
- Which approved job sources a workspace may use is set per workspace: tab menu, **Job sources…**. No choice means all approved job sources (`list_job_sources` and `watch_jobs` honor it).
- Before each poll the server hashes the installed folder again. On a mismatch that job source stops: its rows go stale with "job source files changed, approve again", and the arbiter is told once. The Job sources dialog (and the Jobs panel note) offers APPROVE AGAIN.
- Approval happens only in the UI. No MCP tool approves or installs. Agents pass ids, never commands or paths to run.
- The card says: "Runs every N s with your rights, outside any sandbox."

## Location rules

After `realpath` (also through a symlinked parent), the server refuses to install, approve or run a job source when:

- its folder, or a relative `command` file, is inside a notes folder, a workspace project folder, `$DATA/worktrees` or `$DATA/workspaces`;
- its `cwd` is a notes folder, a worktree or inside `$DATA`;
- an `args` entry breaks the same rules: an absolute one is checked against the barred folders; a relative one with a `/` that leaves the job source folder is refused; entries starting with `-` are skipped, but the part after `=` in `--opt=/abs` is checked;
- an `env.set` value that is an absolute path (for a value with `{id}`, the literal text before the first `{`) is checked against the same barred folders, so `ZENML_PYTHON=/project/.venv/bin/python` is refused. The message names the variable: compute the path inside the script, or use a location outside project folders and the data folder. Values that are not absolute paths (URLs, plain words, `~/...`) are not checked, as for `args`.

A `cwd` inside a project folder is allowed only with a red warning in the card ("runs inside <path>, which agents may edit"). Avoid it.

## Security limits

- Interpreters, CLIs, tool caches and libraries are trusted like any program on `PATH`. They are not pinned.
- Every process of the user can write the job sources folder and `$DATA`. Pinning catches changes made by mistake or by a prompt-steered agent through normal edits, at the next poll. It does not stop a hostile local process.
- The race between hash check and run is accepted.
- Job source output is untrusted input: validated, capped, shown as text, quoted in marked blocks for the arbiter.
- Settings: `JARVIS_JOBS=0` turns the feature off (nothing is spawned). `JARVIS_JOB_SOURCES_DIR` moves the job sources folder. `JARVIS_JOBS_MIN_POLL_S` is for tests: it replaces the lower bounds of `pollS` (15 s) and of the `slow_fields` interval (15 min) with that many seconds, and lowers the `timeoutS` minimum (5 s) to that value when it is below 5, so a spec can poll every second.

## Examples

Test a job source the way the server runs it:

```bash
node bin/jarvis.mjs job-source-check <folder> <id> [<id> ...]
```

It validates the manifest, runs the program with the server's argv, env base, cwd and timeout, validates the output (also a slow run with `--fields` when the manifest has `slow_fields`) and prints the normalized rows, warnings and the folder hash. With a `cancel` member it prints `cancel (not run): [argv]` for the first id; it never runs the cancel command.

Runnable examples: [`templates/job-source/examples/`](../templates/job-source/examples/README.md).

Skeleton: [`templates/job-source/job_source_example.py`](../templates/job-source/job_source_example.py) with [`manifest.example.json`](../templates/job-source/manifest.example.json).

A fast run, `python3 job_source_example.py run-1`:

```json
{"schema": 1, "checked": "2026-11-25T14:05:12Z", "rows": [{"id": "run-1", "label": "example-run-1", "state": "running", "detail": "running", "step": "evaluate", "progress": {"done": 3, "total": 7}, "startedAt": "2026-01-01T08:00:00Z", "finishedAt": null, "link": "https://dashboard.example/runs/run-1"}]}
```

The matching slow run, `python3 job_source_example.py run-1 --fields cost`:

```json
{"schema": 1, "checked": "2026-11-25T14:05:14Z", "rows": [{"id": "run-1", "costUsd": 12.4}]}
```

The optional cancel call, `python3 job_source_example.py --cancel run-1`:

```json
{"schema": 1, "id": "run-1", "ok": true, "state": "stopped"}
```

A whole-poll failure the job source caught itself:

```json
{"schema": 1, "error": "login expired", "errorKind": "auth", "rows": []}
```
