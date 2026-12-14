# Metric sources

A metric source is a small program that prints the current numbers and verdicts of one system (a cluster, a web service, a queue) as JSON. Jarvis runs it on an interval, keeps 24 hours of history and shows one card per source in the Metrics panel above the arbiter chat. No person and no model polls it, and it never wakes the arbiter.

A metric source is a job source folder with `"kind": "metrics"` in its manifest. It lives in the same folder, has the same manifest format version, hash-pinned approval, location rules and security limits as a job source: see [JOB-SOURCES.md](JOB-SOURCES.md). Use a job source for things with ids that start and finish (a CI run); use a metric source for how a system is doing right now. `templates/metric-source/SKILL.md` repeats this page for builder agents: change both together. A skeleton and a runnable example are in [`templates/metric-source/`](../templates/metric-source/).

## How it works

1. The user approves the folder once, in the Jarvis UI (the arbiter proposes it with `propose_job_source`).
2. The server runs the program with no arguments, once per `pollS` for the whole server, however many workspaces show it. A source that no workspace allows is not run.
3. It validates the output and shows the metrics in the Metrics panel of every workspace that allows the source (the same per-workspace list as job sources; empty means all approved). The panel is off until you tick Metrics under Panels in the view menu (the VIEW button) of the Jarvis chat; the switch is kept in the browser per project folder, so every workspace of that project follows it (a workspace without a project folder keeps its own). Under Metrics the menu lists one box per source: it hides or shows that source in the current workspace only (kept in the browser as a list of hidden names, so a source added later is visible by default). With every source hidden the panel stays on and empty.
4. Every good poll adds one line to `metrics-samples.jsonl` in the data dir, one log for the whole server: a source is polled once, so its history is shared by every workspace that shows it, and a new workspace has the full history at once (older per-workspace logs are ignored); lines older than 24 hours are removed (a hourly rewrite that keeps the old file if it fails). After a restart the panel shows the last values, stale, until the first poll answers. The panel itself is never written to the event log.

A card has one of three states. **ok**: the last poll worked and is not older than 3 intervals. **failed**: the last poll failed (non-zero exit, timeout, output that is not valid, no `metrics` array); the last good values stay, dimmed, with the error, and the poll is retried after 1x, 2x, 4x `pollS` (max 5 min). **stale**: no good poll for 3 intervals, or the files changed since the approval (approve again). The tab badge shows `✕N` when a source failed, else `⚠` when one is stale.

## Manifest

Same fields as a job source for `schema`, `name`, `description`, `command`, `cwd`, `env`, `needs`; `kind` is `metrics`. Differences:

| Field | Rule |
|---|---|
| `args` | default `[]`; `{id}` and `{ids}` are refused |
| `pollS` | default 60, clamped 15..3600 |
| `timeoutS` | default 20, clamped 5..300 |
| `slow_fields`, `idPattern`, `maxIds`, `notify` | not used (warned as unknown) |

## Output

One JSON object on stdout, exit code 0; a non-zero exit fails the poll and the last stderr line (300 chars) is the error. Max 2 MB. Env: the same minimal base as a job source plus `env.pass`, `env.set` and `JARVIS_STATUS_SCHEMA=1`.

```json
{"schema": 1, "checked": "2026-11-25T14:05:12Z", "metrics": [
  {"id": "inflight", "label": "Requests in flight", "group": "Load", "value": 41, "always": true},
  {"id": "cache_used", "label": "Cache used", "group": "Cache", "value": 72.5, "unit": "%", "range": [0, 100]},
  {"id": "verdict", "label": "Verdict", "value": "hold", "state": "warn", "always": true},
  {"id": "reason", "label": "Reason", "value": "queue is growing", "text": true}]}
```

| Field | Rule |
|---|---|
| top `schema`, `checked` | optional; `schema` must be `1`; `checked` ISO 8601 |
| `metrics` | required array, at most 200; order is kept, groups appear in order of first use |
| `id` | required, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`, unique in the source; a bad or duplicate one drops the metric |
| `label` | required text, max 80 |
| `value` | finite number, text (max 200; 1000 with `text: true`) or `null`; anything else becomes `null` |
| `group`, `unit` | optional text, max 60 and 16 |
| `state` | `ok`, `warn` or `bad`: colors a text value as a chip, and a number as a tile (see below). The script decides the level from its own thresholds |
| `range` | `[min, max]`: scale of the graph (default: min and max of the history) |
| `text` | `true`: a text value is shown as plain text, not a chip |
| `default` | `false`: hidden until the user shows it |
| `always` | `true`: the user cannot hide it |

Numbers get a graph (at most 60 points: the newest 30 raw, older ones averaged), texts and `null` do not. A bad field is dropped or nulled with a warning (the panel status holds the warnings), unknown fields are ignored. Keep it free of secrets: it is shown and kept for 24 hours.

## Levels on numbers

A number with `state` gets a colored accent bar on its tile, a colored number and sparkline: `ok` green, `warn` amber, `bad` red (only `bad` also tints the tile). Color is the only visible signal; the level (`ok`, `warn`, `crit`) is in the tooltip and the accessible name. A number without `state` stays neutral, and a failed or stale card shows no levels. The script applies its own thresholds:

```sh
cpu=34; state=ok; [ "$cpu" -ge 70 ] && state=warn; [ "$cpu" -ge 90 ] && state=bad
printf '{"schema":1,"metrics":[{"id":"cpu","label":"CPU","value":%s,"unit":"%%","state":"%s"}]}' "$cpu" "$state"
```

## The panel

One card per source with its state edge, source name (hover it for the script file) and time of the last good poll; groups; a value with a graph per number, a chip per text. **Graphs** hides all graphs. Group headers are hidden by default, so the metrics of a card flow as one list (one grid on a wide panel) in the order of the script; the **Group headers** box under Metrics in the Panels menu shows them again (one preference for all workspaces, `localStorage` key `jarvis.metricsGroups`). The dots button in the header (with the count of hidden metrics) and the `N of M shown` link of a card open a filter: tick groups or single metrics (a click on a group row selects all its metrics, a right click clears them; this works with the group headers off too), search by label, **Show all**, **Reset to defaults**. Only differences from the script defaults are stored, per workspace, in the browser (`localStorage` key `jarvis.metrics.<workspace>.metrics`). `always` metrics cannot be hidden. Cards and tiles can be reordered by drag (grip on the card header, a whole tile or row) or `Alt`+arrow keys on a focused grip; **Reset order** in the dots menu undoes it. The order is stored per workspace in the browser (`localStorage` key `jarvis.metricsOrder.<workspace>`, ids only: `{ "s": [source names], "m": { "<source>": [metric ids] } }`); sources and metrics the user has not ordered (new ones) follow the ordered ones in the order of the script, ids that no longer exist are ignored. With group headers on, a metric stays in its group and the order applies within it.

In a wide panel the metrics of a card lay out as a grid of tiles (label and value on top, graph under them); a narrow panel shows one column.

![The Metrics panel with two sources: a kubernetes cluster (nodes, pods, resources) and a web service (traffic, latency, health), each value with a graph of its history](screenshots/metrics-panel.png)

The filter of one card (the `N of M shown` link) lists the groups and metrics of that source; the dots button in the header does the same for all sources:

![The filter of the web-service card open beside the panel: groups Traffic, Latency and Health with a checkbox per metric](screenshots/metrics-filter-card.png)

![The filter of the whole panel from the dots button: every source with its groups and metrics](screenshots/metrics-filter-global.png)

With **Graphs** off the cards show only the values:

![The same panel with the graphs hidden](screenshots/metrics-panel-nographs.png)

A failed source gets a red edge and the error, a stale one an amber edge and the reason; both keep the last values and the old graph, dimmed:

![Three sources: database failed (red), queue stale because its files changed (amber), web-service fresh (cyan)](screenshots/metrics-panel-states.png)

## Check and settings

`node bin/jarvis.mjs job-source-check <folder>` (no ids) validates the manifest, runs the program as the server does and prints the metrics by group with the warnings. `JARVIS_METRICS=0` turns off the Metrics panel, the polling and the arbiter's metrics tools and prompt text; `JARVIS_JOBS=0` turns off metric sources too. The arbiter has `list_metric_sources` and `metrics_status` (current values from memory, no run).
