---
name: metric-source
description: 'Build a metric source for a system whose health is a set of numbers and verdicts (a cluster, a web service, a queue, a cache): a small deterministic, read-only program that prints the current metrics as JSON, so Jarvis shows them as cards with graphs in the Metrics panel and nobody (no person, no model) has to poll them. Use when asked to "make a metrics view / metric source for X". For jobs with ids and a lifecycle use the runner-source skill instead.'
---

# Build a metric source

A metric source is a folder with `manifest.json` and a small program, installed next to the runner sources and approved the same way. Jarvis runs the program on an interval, with no arguments, and reads one JSON object from its stdout: the current value of every metric. Jarvis keeps the history and draws it. This file is enough to build one. `<jarvis repo>` is the folder that holds `bin/jarvis.mjs`.

**Metric source or runner source?** A runner source tracks things with ids that start and finish (a CI run, a deploy) and tells the arbiter when one changes state. A metric source shows a few numbers, verdicts and short texts about one system right now. It has no ids, no lifecycle and never wakes the arbiter. If you want "tell me when it breaks", build a runner source; if you want "show me how it is", build a metric source.

## Contract (output schema v1)

**How Jarvis calls the program.** `manifest.command` + `manifest.args` (no placeholders). No shell, argv only. cwd is the folder. Env is a minimal base (`PATH`, `HOME`, `USER`, `LANG`, `TZ`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `SSL_CERT_FILE`, `HTTPS_PROXY`, `NO_PROXY`), plus `env.pass` names, plus `env.set`, plus `JARVIS_STATUS_SCHEMA=1`. One process per source per interval for the whole server, however many workspaces show it.

**What the program prints.** Exactly one JSON object on stdout, exit code 0. Anything else fails the poll: a non-zero exit, a timeout, output that is not a JSON object, no `metrics` array, output over 2 MB. The last stderr line (300 chars) becomes the error shown on the card. The last good values stay on the card, marked failed. A failed poll is retried after 1x, 2x, 4x `pollS` (max 5 min). After 3 intervals with no good poll the card is marked stale.

```json
{"schema": 1, "checked": "2026-11-25T14:05:12Z", "metrics": [
  {"id": "inflight", "label": "Requests in flight", "group": "Load", "value": 41, "always": true},
  {"id": "cache_used", "label": "Cache used", "group": "Cache", "value": 72.5, "unit": "%", "range": [0, 100]},
  {"id": "verdict", "label": "Verdict", "value": "hold", "state": "warn", "always": true},
  {"id": "reason", "label": "Reason", "value": "queue is growing, wait before adding load", "text": true}]}
```

| Field | Rule |
|---|---|
| top `schema` | optional, `1`; another value fails the poll |
| top `checked` | optional ISO 8601 UTC |
| `metrics` | required array, at most 200 (the rest is dropped with a warning). Order is kept: groups appear in the order of their first metric |
| metric `id` | required, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$` (no `/`), unique in the source. A bad or duplicate id drops the metric. Keep ids stable: the history is stored per id |
| metric `label` | required text, max 80, control characters removed |
| metric `value` | a finite number, a text (max 200; max 1000 with `text: true`), or `null` for "no value now". Anything else becomes `null` with a warning |
| metric `group` | optional text, max 60: the section header on the card |
| metric `unit` | optional text, max 16 (`%`, `ms`, `req/s`): shown after the number |
| metric `state` | optional `ok`, `warn` or `bad`: colors a text value as a chip, and a number as a tile (accent bar, colored number and graph; `bad` is red and tints the tile). Compute it in the script from your own thresholds; no `state` stays neutral. Others are dropped |
| metric `range` | optional `[min, max]`, finite, min below max: the scale of the graph. Without it the graph scales to the history |
| metric `text` | `true`: a text value is a sentence shown as plain text, not a chip |
| metric `default` | `false`: hidden until the user shows it (secondary metrics) |
| metric `always` | `true`: the user cannot hide it. Wins over `default: false` |
| metric `hint` | optional text, max 300: one or two plain sentences on what the metric means for a non-expert, e.g. "Share of requests that failed in the last minute." Shown in the tooltip under the value. Longer text is dropped |

Numbers get a graph; texts and `null` do not. Unknown fields are ignored with one warning. Warnings reach the user (panel status), never the arbiter. Output is shown as text and kept in a log for 24 hours: no secrets in it.

**Manifest.** Full example: `manifest.example.json`.

| Field | Default and limits |
|---|---|
| `schema` | `1`: the manifest format version (see `docs/FORMAT-CHANGES.md`). Not the output `schema` |
| `name` | required, `^[a-z0-9][a-z0-9-]{0,39}$`, equals the folder name |
| `kind` | `metrics` (required: it tells Jarvis this is not a runner source) |
| `description` | required, one line |
| `command` | required argv. A relative entry is a file of the folder (it is hashed); others come from `PATH`. Never `claude` |
| `args` | `[]`. `{id}` and `{ids}` are refused |
| `cwd` | default: the folder. Leave it unset |
| `pollS` | 60, clamped 15..3600. As slow as the user can accept |
| `timeoutS` | 20, clamped 5..300; the child is killed after it |
| `env.pass`, `env.set`, `needs` | as for runner sources: names taken from the server env, fixed values (no secrets, shown on the approval card), human prerequisites (VPN, login) shown with errors |

**Folder limits.** Regular files only, no symlinks, at most 50 files and 1 MB, no `.venv`, `node_modules`, `__pycache__`.

**Where it goes.** Build it in `<your worktree>/metric-sources/<name>/`, outside any notes folder and project folder. Installed sources live in the folder `paths.sourcesDir` of `runners.json` names (example default `~/.config/jarvis/runner-sources/`), one `<name>/` folder per source; only the user installs, by approving in the UI.

## Examples

- `manifest.example.json` and `metric_source_example.py` here: the smallest source, with groups, a unit and range, a hidden-by-default metric, a verdict and a text.
- `examples/json-file/`: reads `values.json`; run it first, copy it.

Shapes that work well in practice (use them as a pattern, not as code to copy):
- A **cluster** source: a group per kind of thing (`Nodes`, `Pods`, `Problems`), one counter per metric as a number, the pool headroom as a number with a `range`, and a text metric for what needs attention.
- An **web service** source: groups `Load`, `Queue`, `Cache`, `Throughput`, `Latency`, `Limits`; ratios as 0..100 with unit `%`; the important ones (`inflight`, `verdict`) with `always: true` and the secondary ones with `default: false`; `verdict` as a text with `state` `ok`, `warn` or `bad`; a suggestion and its `reason` as texts (`reason` with `text: true`).

Check one: `node <jarvis repo>/bin/jarvis.mjs runner-check <folder>` (no ids). It validates the manifest, runs the program as the server would and prints the metrics by group with the warnings. See `examples/README.md`.

## Pitfalls

- Print 0..100 with unit `%`, not 0..1. Say the unit in `unit`, not in the label.
- Keep the ids stable and the labels human. Renaming an id starts a new history.
- Keep each `label` short, about 14 characters or less, so it fits the metrics panel: one or two words, no parentheses, no thresholds or units. Units go in `unit`, explanations in a description. Any language, just short.
  Good: `CPU`. Bad: `CPU usage, busiest core (alert above 80%)`.
- One scrape per poll. If the program needs two readings to compute a rate, keep the last reading in a file outside the folder (`$XDG_CACHE_HOME/<name>/state.json`; the folder is hashed and read-only for the approval). The server runs one process per source at a time, so the state file has one writer.
- Print `null` for a metric you could not read this time, not `0`: `0` is a value and draws a false drop.
- A number that has a healthy range carries a `state` computed by the script, e.g. `cpu=34; state=ok; [ "$cpu" -ge 70 ] && state=warn; [ "$cpu" -ge 90 ] && state=bad`. Leave it out when there is no threshold.
- Texts that are verdicts are short (`ok`, `hold`, `back-off`) and carry a `state`; a sentence is a text with `text: true`.
- Logs and progress bars on stdout break the JSON. Send them to stderr, or print nothing.
- `"command": ["check.sh"]` without the exec bit fails with `spawn ... EACCES`. Use `["sh", "x.sh"]` or `["python3", "x.py"]`.
- A hard-coded user value (cluster, namespace, URL) in the code is wrong: put it in `env.set`.
- Do not call `claude`, an LLM or a login command. On an auth failure exit non-zero with a clear last stderr line ("login expired, run ... "); put the prerequisite into `needs`.
- `runner-check` skips the location rules and approval. A folder inside a project, notes folder or worktree is refused later by the server.

## Hard rules

- **Deterministic and read-only.** A script only: no LLM, no agent, no `claude`. Never start, stop, scale or change anything in the system you read.
- **No secrets** in the output, in `manifest.json` or in the code. Credentials come from the user's existing login or config (CLI config files, names in `env.pass`).
- **Self-contained folder:** no symlinks, no `.venv` or `node_modules`, at most 50 files, under 1 MB. Dependencies come from the system or a tool cache, pinned by version (`uv run --no-project --with <pkg>==<version>`).
- **No user or project values in the code.** They go to `manifest.json` `env.set`.
- **Not in a project.** Do not point `cwd` at a project folder, a notes folder or a worktree.
- Existing scripts and notes of the project are sources of facts (how the numbers are read). Do not edit or replace them.

## Steps

1. **Discover where the numbers come from.** Look in your task, the project's notes, skills and scripts for how the user reads this system today: a CLI (`kubectl`, a vendor CLI), a metrics endpoint (Prometheus text, `/metrics`, a JSON status URL), a dashboard query, a status file. Write down: which numbers matter, what unit each has, what range is normal, which are secondary, what the login or VPN needs, and how long one read takes. Ask the task giver which one or two metrics must never be hidden and whether a verdict (ok, hold, back-off) exists or is wanted.
2. **Choose metrics and groups.** One metric per number a person looks at. Group by topic (3 to 7 groups). Mark the one or two that tell "is it fine" as `always: true`, secondary ones `default: false`. Decide each unit and whether `range` makes sense (a percentage does; a count does not).
3. **Write the program** in `<your worktree>/metric-sources/<name>/` (`name`: lower case, digits, dashes). Start from `metric_source_example.py` or write the same in any language. It must: take no arguments; do one read of the system; print exactly one JSON object with `"schema": 1`; print `null` for what it could not read; exit non-zero with a clear last stderr line when the whole read fails; finish within `timeoutS`.
4. **Write `manifest.json`** from `manifest.example.json`: `kind: "metrics"`, `description`, `command` with files relative to the folder, `pollS` (slowest the user accepts; 60 is a good default), `timeoutS`, `env.pass` and `env.set`, `needs`.
5. **Test on the real system.** Run `node <jarvis repo>/bin/jarvis.mjs runner-check <folder>`: read the groups, values and units and compare them by hand with the source of truth. Run it once without the login or network, if you can do that without changing the user's setup, and check the error is a clear sentence. Fix until it prints `OK` and explain any warning you leave.
6. **Report.** Your final message: the VERDICT line, the folder path, the source name, the `runner-check` output, the list of metrics with group, unit and why each is `always` or `default: false`, and the `needs`. Do not install anything. The arbiter proposes your folder with `propose_runner_source` (name, absolute folder path, your report); an approval card appears and only the user approves it in the Jarvis UI. Outside Jarvis, tell the user to copy the folder into `~/.config/jarvis/runner-sources/` and approve it in the Runner sources dialog.
