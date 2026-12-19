# Metric collectors

A metric collector is a small program that prints the current numbers and verdicts of one system (a cluster, a web service, a queue) as JSON. Jarvis runs it on an interval, keeps a history of the samples (`limits.retentionHours`, default 24 hours) and shows one card per collector in the Metrics panel above the arbiter chat. No person and no model polls it, and it never wakes the arbiter.

This page is the contract. Field details are not repeated here: [`templates/metric-collector/schema.json`](../templates/metric-collector/schema.json) describes `manifest.json` (schema 1) and [`src/metric-collectors/metric-collectors-config.schema.json`](../src/metric-collectors/metric-collectors-config.schema.json) describes `metric-collectors.json`. Builder agents use [`templates/metric-collector/SKILL.md`](../templates/metric-collector/SKILL.md), a skeleton program and [examples](../templates/metric-collector/examples/README.md). Jarvis is at `1`.

Metric collectors are their own feature, separate from runners: own folder, own registry, own config file, own approval. A collector is a pure poller with no ids and no state in Jarvis: use a runner source for things with ids that start and finish (a CI run), a collector for how a system is doing right now.

## Terms

- **Metric collector** (collector): an approved folder with `manifest.json` and a program. The manifest `name` equals the folder name.
- **Metric**: one row in the Metrics panel, produced by a collector.

## How it works

1. The user approves the folder once, in the UI. Approval pins the exact files by hash.
2. On every tick (`pollS`, default 60 s) the server starts the program: `command` plus `args`, no shell, no arguments, cwd the collector folder unless `cwd` says otherwise. `timeoutS` (default 20 s) kills it. At most `limits.maxConcurrent` collector programs run at once.
3. The server validates the answer and shows it in the Metrics panel of every workspace that allows the collector. A good poll records one sample in the shared history.
4. A failed poll backs off 1x, 2x, 4x the tick, and the last good values stay on the card, marked failed (the program ran and failed) or stale (it could not run at all, or no good poll for 3 intervals). The arbiter reads the current values with `metric_collector_status`; nobody is told when a value changes.

## Output

One JSON object on stdout, exit 0; logs go to stderr:

```json
{"schema": 1, "checked": "2026-12-17T14:05:12Z", "metrics": [{"id": "inflight", "label": "Requests in flight", "group": "Load", "value": 41, "always": true}]}
```

- `schema` (optional) is the output version; a higher one than Jarvis knows fails the poll. `checked` is when the values were read.
- Each row has `id` (required, stable: the history is stored per id), `label` (required, short) and `value`: a finite number, a short text, or `null` for "could not read it this time" (never 0).
- Optional row fields: `group` (the card section), `unit`, `state` (`ok`, `warn`, `bad`, colors the value), `range` (`[min, max]`, fixes the graph scale), `text: true` (a sentence shows as plain text), `default: false` (hidden until the user shows it), `always: true` (cannot be hidden), `hint` (the tooltip sentence).
- At most `limits.maxRows` rows (default 200); the rest are dropped with a warning. Output over the byte cap, a timeout, a non-zero exit or output that is not one JSON object fails the poll; the last stderr line (300 characters) becomes the error on the card.
- Output is untrusted: every field is checked at this boundary, a bad field is dropped or nulled with a warning (in the panel detail) and nothing throws. The samples land in a log kept for `limits.retentionHours`, so never print secrets.

## Config file metric-collectors.json

- Location: `$XDG_DATA_HOME/jarvis/metric-collectors.json` (`$DATA`, default `~/.local/share/jarvis`). Read once at server start; changes need a restart. There is no env flag for this feature.
- Missing: Jarvis writes the example with defaults ([`metric-collectors.example.json`](../templates/metric-collector/metric-collectors.example.json)), logs one line and starts.
- Must-have: `version`, `enabled`, `paths.sourcesDir`, `limits.maxConcurrent`. Missing or invalid: the server prints a plain message and exits with code 1 before it listens. `enabled: false` turns the feature off: no collector runs, the arbiter gets no collector tools or prompt text, the Metrics panel stays empty.
- Everything else (`limits`, `defaults`): invalid gives one warning line and the default is used. An unknown key is a warning that names it. A manifest `pollS` or `timeoutS` is clamped into `limits`.

## Where things live

| Path | What |
|---|---|
| `paths.sourcesDir` (example `~/.config/jarvis/metric-collectors/`) | Installed collectors, one folder per name; a copied folder needs approval on each machine |
| `$DATA/metric-collector-sources.json` | Approvals `{name: {sha256, approvedAt, files}}` |
| `$DATA/metric-collector-staging/<name>-<hash16>/` | Snapshot of a proposal |
| `$DATA/metric-collector-old/<name>-<date>/` | Version a newer approval replaced |
| `$DATA/metric-collector-samples.jsonl` | One line per good poll, shared by all workspaces, pruned by safe rewrite (not the event log) |
| `$DATA/metric-collector-settings.json` | Per collector, each map only when non-empty: the show mode of each metric and the global enabled flag (only `false` is stored) |
| `$DATA/workspaces/<ws>/metrics-ui.json` | The Metrics panel layout of one workspace (the panel switch, hidden sources, per-metric visibility, order, groups, graphs) |

## Approval

- Same flow and safety rules as a runner source ([RUNNERS.md](RUNNERS.md)): the folder hash pins every file, the card shows manifest, files, hashes and warnings, and only the user approves. The arbiter offers a finished folder with `propose_metric_collector` (needs a notes folder, the decision is recorded in `metric-collectors.md` there); a hand-placed folder shows as `not approved` and APPROVE in the dialog pins it as it is (a folder that changed since answers 409).
- Before every poll the server hashes the folder again. On a mismatch the collector stops, its card goes stale ("collector files changed, approve again") and the arbiter is told once.
- Which approved collectors a workspace may use: the **Enabled in this workspace** switch of each collector in the **Metric collectors** tab of Workspace setup (right-click the workspace tab). No choice means all. The view (gear menu **Metric collectors…** globally, that tab in one workspace) is one master-detail list: every collector with its state chip, the pending proposals, and a detail pane with the facts, the code before an approval, the failure box of a failed collector and the **Show mode** tab.
- The detail pane also shows the manifest config as form fields, saved by the dialog's **SAVE**: **Description**, **Poll every**, **Timeout** and the value of each `env.set` key the manifest has (no new keys). Read-only above them: the command line, `needs`, the approval hash with its state. The save goes through `PATCH /api/metric-collectors/config`: the server validates against the manifest rules and the `limits` clamps, rewrites `manifest.json` atomically (temp file plus rename) and re-pins the approval at the new hash, so an approved collector stays approved (the code files are untouched, the folder hash changes and the pin follows it). The hub rescans and polls with the new manifest from its next tick; nothing restarts. A collector whose folder changed since its approval is refused ("approve or reject that change first"), so the save cannot silently approve modified files past the review gate.
- **Disabled everywhere** (global scope switch) turns a collector off in every workspace at once. The per-workspace choices are kept and take effect again when it comes back.
- **Show mode** (per metric, in the detail pane): **Always shown** puts the metric on the card even when the panel layout hides it, **Off by default** hides it until you show it, **Default** follows the collector's own `always` and `default` words.
- Which metrics the panel shows is a per-workspace choice in the **Metrics** tab of Workspace setup: one checkbox per metric (**Always shown** metrics have no checkbox), the order of the cards and their tiles by drag, graphs on by default. The tab saves the whole layout (`metrics-ui.json`) with its **Save tab**; the panel's own Graphs button still toggles the graphs at once.
- The Metrics panel header counts what is wrong: **N failed** (a failed collector, a link that opens the collector in the **Metric collectors** tab), **N critical** and **N warning** (metrics above their threshold), **N stale**; with nothing wrong it shows the neutral **N collectors**. Under a 520px panel the counts collapse into one **N issues** chip whose tooltip lists the parts. The **N hidden** link and the Settings button open the **Metrics** tab; a folded section keeps only the header row.
- A failed collector has no card: its values are not trusted to be current, it lives on the header chip. A stale one keeps its card with its last values, the time coloured and the tooltip "Showing last values". A metric above its threshold tints its whole row or tile (amber or red) and its tooltip names the level (Warning or Critical); a null value shows the words "no data".
- The panel lays the cards out as tiles from 640px up (each tile at least 240px, at most five per row); hover a sparkline for the value and time of the nearest point. A long text metric clamps to two lines with a More button that shows the full text.
- The program runs with your rights, outside any sandbox. Approve only what you read.

## Location rules and security

- Location rules as for runner sources: after `realpath` the server refuses a collector whose folder or `command` file is inside a notes folder, a project folder, `$DATA/worktrees` or `$DATA/workspaces`; the same rules apply to `cwd`, `args` entries and absolute `env.set` values.
- The program is deterministic and read-only: no LLM call, no `claude` process (a `claude` command is refused), no change to the system it reads.
- Env: the same minimal base as a runner source, plus `env.pass` names and `env.set` values. `ANTHROPIC_*` and `CLAUDE*` are refused; loader and interpreter variables are refused in `env.set`.
- Self-contained folder: plain files only, no symlinks, no `.venv`, `node_modules` or `__pycache__`, file count and size capped by the folder limits of the runners config.

## Testing

```bash
node bin/jarvis.mjs metric-collector-check <folder>
```

It validates the manifest, runs the program once as the server does, validates the output and prints the metrics by group with the warnings. It skips the location rules and the approval; the server checks both.
