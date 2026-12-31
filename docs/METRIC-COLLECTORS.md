# Metric collectors

A metric collector is a small program that prints the current numbers and verdicts of one system (a cluster, a web service, a queue) as JSON. Jarvis runs it on an interval, keeps a history of the samples (`limits.retentionHours`, default 24 hours) and shows one card per collector in the Metrics panel above the arbiter chat. No person and no model polls it, and it never wakes the arbiter.

This page is the contract. Field details are not repeated here:

- [`templates/metric-collector/schema.json`](../templates/metric-collector/schema.json) describes `manifest.json`: schema 1, plus an optional `thresholds` object a program reads from its own manifest, so a user tunes thresholds without touching the pinned program.
- [`src/metric-collectors/metric-collectors-config.schema.json`](../src/metric-collectors/metric-collectors-config.schema.json) describes `metric-collectors.json`.
- Builder agents use [`templates/metric-collector/SKILL.md`](../templates/metric-collector/SKILL.md), a skeleton program and [examples](../templates/metric-collector/examples/README.md).

Jarvis is at `1`.

Metric collectors are their own feature, separate from runners: own folder, own registry, own config file, own approval. A collector is a pure poller with no ids and no state in Jarvis: use a runner source for things with ids that start and finish (a CI run), a collector for how a system is doing right now.

Contents:

- [Terms](#terms)
- [How it works](#how-it-works)
- [Output](#output)
- [Config file metric-collectors.json](#config-file-metric-collectorsjson)
- [Where things live](#where-things-live)
- [Approval](#approval)
- [The dependents guard](#the-dependents-guard)
- [The Metric collectors dialog](#the-metric-collectors-dialog)
- [The Metrics panel](#the-metrics-panel)
- [The bundled host-metrics collector](#the-bundled-host-metrics-collector)
- [HTTP endpoints](#http-endpoints)
- [Location rules and security](#location-rules-and-security)
- [Testing](#testing)

## Terms

- **Metric collector** (collector): an approved folder with `manifest.json` and a program. The manifest `name` equals the folder name.
- **Display label**: the manifest's optional `label`, a user-facing name shown instead of `name` everywhere in the UI (dialog rows and head, panel card, Workspace setup). The `name` stays the id: the folder, the approval pin, the workspace lists and the API all keep keying on it, and the raw name stays available in tooltips. Absent or empty `label` shows the name.
- **Metric**: one row in the Metrics panel, produced by a collector.

## How it works

![The Metric collectors dialog: the cluster-health collector with its healthy verdict strip, headline value and sparkline](screenshots/collectors-dialog.png)

1. The user approves the folder once, in the UI. Approval pins the program file the manifest's `command` points at by hash.
2. On every tick (`pollS`, default 60 s) the server starts the program: `command` plus `args`, no shell, no arguments, cwd the collector folder unless `cwd` says otherwise. `timeoutS` (default 20 s) kills it. At most `limits.maxConcurrent` collector programs run at once.
3. The server validates the answer and shows it in the Metrics panel of every workspace that allows the collector. A good poll records one sample in the shared history.
4. A failed poll backs off 1x, 2x, 4x the tick, and the last good values stay on the card, marked failed (the program ran and failed) or stale (it could not run at all, or no good poll for 3 intervals). A workspace opened or enabled during the backoff gets the last result, good or failed, at once. The arbiter reads the current values with `metric_collector_status`; nobody is told when a value changes.

## Output

One JSON object on stdout, exit 0; logs go to stderr:

```json
{"schema": 1, "checked": "2026-12-17T14:05:12Z", "metrics": [{"id": "inflight", "label": "Requests in flight", "group": "Load", "value": 41, "always": true}]}
```

- `schema` (optional) is the output version; a higher one than Jarvis knows fails the poll. `checked` is when the values were read.
- Each row has `id` (required, stable: the history is stored per id), `label` (required, short) and `value`: a finite number, a short text, or `null` for "could not read it this time" (never 0).
- Optional row fields: `group` (the card section), `unit`, `state` (`ok`, `warn`, `bad`, colors the value), `range` (`[min, max]`, fixes the graph scale), `text: true` (a sentence shows as plain text), `default: false` (hidden until the user shows it), `always: true` (cannot be hidden), `hint` (the tooltip sentence), `headline: true` (the collectors dialog's live strip shows this metric's value and sparkline; a numeric shown row only, without it the first shown numeric metric headlines; an older Jarvis that does not know the field ignores it).
- At most `limits.maxRows` rows (default 200); the rest are dropped with a warning.
- A poll fails on: output over the runners setting `limits.maxOutputBytes` (the shared cap of `runners.json`, not a collector setting), a timeout, a non-zero exit, or output that is not one JSON object. The last stderr line (300 characters) becomes the error on the card.
- Output is untrusted: every field is checked at this boundary, a bad field is dropped or nulled with a warning (in the panel detail) and nothing throws. The samples land in a log kept for `limits.retentionHours`, so never print secrets.

## Config file metric-collectors.json

- Location: `$XDG_DATA_HOME/jarvis/metric-collectors.json` (`$DATA`, default `~/.local/share/jarvis`). Read once at server start; changes need a restart. There is no env flag for this feature.
- Missing: Jarvis writes the example with defaults ([`metric-collectors.example.json`](../templates/metric-collector/metric-collectors.example.json)), logs one line and starts.
- Must-have: `version`, `enabled`, `paths.sourcesDir`, `limits.maxConcurrent`. Missing or invalid: the server prints a plain message and exits with code 1 before it listens.
- `enabled: false` turns the feature off: no collector runs, the arbiter gets no collector tools or prompt text, the Metrics panel stays empty.
- Everything else (`limits`, `defaults`): invalid gives one warning line and the default is used. An unknown key is a warning that names it. A manifest `pollS` or `timeoutS` is clamped into `limits`.

## Where things live

| Path | What |
|---|---|
| `paths.sourcesDir` (example `~/.config/jarvis/metric-collectors/`) | Installed collectors, one folder per name; a copied folder needs approval on each machine |
| `$DATA/metric-collector-sources.json` | Approvals `{name: {sha256, approvedAt, files}}`; `sha256` pins the program file, not the manifest |
| `$DATA/metric-collector-seeds.json` | The shipped script hash of each bundled collector the seed installed (`{name: shippedHash}`); a folder the user deleted stays deleted because this marker survives it |
| `$DATA/metric-collector-staging/<name>-<hash16>/` | Snapshot of a proposal |
| `$DATA/metric-collector-old/<name>-<date>/` | Version a newer approval replaced |
| `$DATA/metric-collector-samples.jsonl` | One line per good poll, shared by all workspaces, pruned by safe rewrite (not the event log) |
| `$DATA/metric-collector-settings.json` | Per collector, each map only when non-empty: the show mode of each metric (`showMode`) and the Runs control (`globalEnabled`: `true` = Everywhere, `false` = Nowhere, no key = Per workspace) |
| `$DATA/workspaces/<ws>/metrics-ui.json` | The Metrics panel layout of one workspace (the panel switch, hidden sources, per-metric visibility, order, groups, graphs) |

## Approval

- Same flow and safety rules as a runner source ([RUNNERS.md](RUNNERS.md)): the card shows manifest, files, hashes and warnings, and only the user approves.
- The pin covers only the program file the manifest's `command` points at. Editing `manifest.json` (pollS, label, thresholds) keeps the collector approved; editing the program makes it changed. A folder whose command runs only programs outside the folder pins every file except `manifest.json`.
- The folder rules still run: plain files, no symlinks, no `.venv` or `node_modules`, the file and size caps. `__pycache__` folders and `.pyc` files are skipped by the hash.
- The arbiter offers a finished folder with `propose_metric_collector` (works without a notes folder; with one the decision is recorded in `metric-collectors.md` there, without one the decision note is skipped with a warning and the approval card still decides).
- A hand-placed folder shows as `not approved`, and APPROVE in the dialog pins it as it is. A folder that changed since answers 409.
- An update proposal of an installed collector lists as its own row under the installed one, its "Not approved" chip beside the same name. Its review pane holds the code-first review: **Approve** stays off until every file was opened, and the reason counts what you opened.
- Before every poll the server hashes the pinned program again. On a mismatch the collector stops, its card goes stale ("files changed, approve again") and each workspace whose pipelines tick on it is told once (see [the dependents guard](#the-dependents-guard)).
- A poll can never cause that stop by itself: collector processes run with `PYTHONDONTWRITEBYTECODE=1`, and the hash skips `__pycache__` folders and `.pyc` files, so Python bytecode caches are invisible to the approval state.

![An update proposal in the list: its row under the installed one, the review pane with the opened-file count next to Approve](screenshots/collectors-proposal.png)

## The dependents guard

A pipeline whose `pool_autoscale.metrics` names a collector ticks on it ([PIPELINES.md](PIPELINES.md#pool-and-autoscale)). The server builds this join for each collector from the workspace's catalog specs (parsed once) plus its running pipelines, and shows it wherever a decision about the collector is made:

- API: rows of `GET /api/metric-collectors` carry `dependents: {count, names}` while at least one pipeline names the collector. In a workspace scope the names are that workspace's pipelines; in the global scope they are the union over every workspace. A row no pipeline names carries no `dependents` field.
- The `metric_collector_proposed` event carries the same `dependents` object, so the approval card warns before the decision.
- Dialog: the collector's head row shows a cyan "N pipelines" chip; its tooltip and the muted line under the head list the pipeline names. A proposal row shows both too.
- The review pane of a not-approved or changed collector, the proposal detail and the approval card show an amber warning bar: "Changing this collector affects N pipelines: ..." (no "running": the join counts catalog specs, which may never have started).
- Notes: the approve or reject note of a decision names the pipelines of each workspace that reference the collector. When an out-of-band edit flips an approved collector to changed, every workspace whose pipelines tick on it gets one system note naming them; a collector nothing depends on stays quiet.
- The guard is informational: no action (approve, reject, the Runs control, the workspace switch) is refused because of dependents.

![The review pane of a proposal a pipeline ticks on: the cyan "1 pipeline" chip, the muted pipeline names line under the head, the amber warning bar](screenshots/collectors-dependents.png)

## The Metric collectors dialog

Scope and views:

- Which approved collectors a workspace may use: the **Enabled in this workspace** switch of each collector in the **Metric collectors** tab of Workspace setup (right-click the workspace tab). No choice means all.
- The view (Settings menu **Metric collectors...** globally, that tab in one workspace) is one master-detail list.

The sidebar is quiet:

- An approved healthy row carries no chip; only exceptions do (**not approved**, **changed**, **failed**).
- Group headers with counts order the rows: **Running here**, **Failing**, **Not running here** in a workspace view; **Running**, **Not approved**, **Disabled everywhere** in the global view. The global view has no **Failing** group (it carries no failure data), and its not approved rows group apart from **Running**.
- Every group sorts alphabetically by the display name (the **Label**, the folder name as the fallback), the name the row itself shows; proposal rows sort the same way.

The detail pane:

- A fixed head (name, state chips, a live strip: verdict chip, last poll, headline value, sparkline) over four peer tabs: **Settings**, **Manifests**, **Show Mode**, **Code**. While a **Sync now** poll runs, the glyph button at the end of the strip spins and the last-poll slot reads "polling..."; the strip refreshes when the poll lands.
- A not-approved or externally changed collector opens on a code-first review instead: description, a facts line, the full-height code and the action bar with **Approve** under it.
- With no collectors and no proposals the dialog shows an empty state: three numbered steps, the prompt as a copyable chip, the sources folder as a footnote, and a footer with only **Close**.
- Otherwise a quiet **New collector** text button sits pinned under the scrolling list (it never scrolls away). One click pins a **New collector** draft row above every group and opens the prompt builder in the detail pane: five type chips (**Process stats**, **Disk**, **GPU**, **API endpoint**, **Log tail**) whose starter target and details load into the **Target**, **Details** and **Poll every** fields, a read-only preview that shows exactly the composed prompt, **Send to chat** (posts it to the arbiter of the workspace) and **Copy** as the clipboard fallback. The created collector still lands as a chat proposal under the opened-files approval gate.

The **Settings** tab holds three sections on the Connections dialog pattern: each a bold title with its muted storage caption in a left column, the rows one grid with a plain 140 px label column (wide enough that no env key spills into its field), and thin dividers.

- **Status and scope** ("machine settings, not in manifest.json"): the workspace switch and, in the global scope, the Runs control.
- **Run settings** ("Saved into manifest.json; poll runs, timeout kills."):
  - The **Label** input (the display name; empty shows the name itself).
  - **Poll every** and **Timeout** as uniform 84 px seconds fields with the muted unit "s" inside at their left and one-click preset chips right of them (minimum 1); the same rows as the Runners dialog's Settings tab.
  - One password-type secret field per `env.set` key the manifest has (no new keys): it never prefills the stored value, its only hint is the dim placeholder "stored, leave empty to keep", and it has no reveal or Copy button.
- **About** ("saved into manifest.json"): the description as wrapped read-mostly text with an **Edit** action, the **Command** row, one plain **Needs** row per need (the label only on the first, every following one a continuation under an empty label), the **Commit** row (the manifest hash) and the **Approved** row (the exact DD-MM-YYYY HH:mm stamp, not a relative age).
- An invalid number shows its plain-word rule in the row's second line, only while it is invalid ("Poll every must be a number of seconds from 15 to 3600.", with the real `limits`), and keeps **Save & Close** off, rendered in a clearly disabled style.
- The save goes through `PATCH /api/metric-collectors/config`: the server validates against the manifest rules and the `limits` clamps and rewrites `manifest.json` atomically (temp file plus rename). The approval pin is the program hash, which this edit never touches, so an approved collector stays approved. The hub rescans and polls with the new manifest from its next tick; nothing restarts. A collector whose folder changed since its approval is refused ("approve or reject that change first"), so the save cannot silently approve modified files past the review gate.
- The save of the config fields never asks for a new approval: approval is only for chat-generated creations and for programs that changed from outside the dialog.

**Runs** (the global tri-state, above the per-workspace switch, stored as `globalEnabled`):

- **Everywhere** runs the collector in every workspace; its `true` overrides every workspace list.
- **Nowhere** turns it off in every workspace at once.
- **Per workspace** (the normal state, no stored override) lets each workspace's **Enabled in this workspace** setting decide.
- The per-workspace choices are kept and take effect again when the override is cleared.

**Show mode** (per metric, the `showMode` of the detail pane) is an override list:

- One row per metric with its live value, a one-line expandable explanation and one effective-state control: the eye button with its label (**Shown**, **Hidden**, **Default: shown**, **Default: hidden**; the label always states the effective state).
- Clicking the eye of a quiet row overrides the collector's own `always` and `default` words: **Shown** puts the metric on the card even when the panel layout hides it, **Hidden** hides it. Clicking the eye of an overridden row returns it to the default.
- Only overridden rows carry the amber mark. The head of the list holds the collector name and a search, group headers fold their rows, and the **N overrides** summary has **Reset all**, which returns everything to the defaults.
- Overrides save with the dialog's **Save & Close**; they are machine settings, not part of `manifest.json`.

The **Code** tab and the review pane of a not-approved or changed collector share one viewer that fills the pane's height (the code is the only scroller):

- The review pane lists every file; the **Code** tab lists every file except `manifest.json`, which has its own tab.
- Every file you opened gets a green viewed dot. A **Wrap** toggle is on by default (long lines fold instead of scrolling sideways).
- A file past the 400-line cap shows the amber totals notice ("Showing 400 of 450 lines. The last 50 lines of this file are not shown.").
- **Approve** stays off until every file was opened, and the reason sits next to the button ("Both files opened (1 of 2)"). The review action bar with the reason field, **Reject** (a proposal only) and **Approve** sits under the code.

## The Metrics panel

- The panel is on by default for a new workspace; the switch lives per workspace in `metrics-ui.json`.
- The gear button on the panel head opens the settings popover: **Group headers** (off by default; while on, a dragged tile stays inside its group), **Show graphs** (the same setting as the **Graphs** head button) and one box per source (hidden sources of this workspace).
- Which metrics the panel shows is a per-workspace choice in the **Panel metrics** tab of Workspace setup: one checkbox per metric (**Always shown** metrics have no checkbox), the order of the cards and their tiles by drag, graphs on by default. The tab saves the whole layout (`metrics-ui.json`) with its **Save & Close**; the panel's own settings popover (the head gear) still toggles the graphs at once.
- The header counts what is wrong: **N failed** (a failed collector; a link opens it selected in the **Metric collectors** dialog), **N critical** and **N warning** (metrics above their threshold), **N stale**; with nothing wrong it shows the neutral **N collectors**.
- Under a 520px panel the counts collapse into one **N issues** chip whose tooltip lists the parts. The **N hidden** link and the **Panel metrics** button open the **Panel metrics** tab; a folded section keeps only the header row.
- A failed collector has no card: its values are not trusted to be current, it lives on the header chip. When every collector the panel shows failed, the body names each one with its error and an **Open collectors dialog** button. A stale one keeps its card with its last values, the time coloured and the tooltip "Showing last values".
- A metric above its threshold tints its whole row or tile (amber or red) and its tooltip names the level (Warning or Critical); a null value shows the words "no data".
- The panel lays the cards out as tiles from 640px up (each tile at least 180px, every tile one fixed height whatever its content; with **graphs** off the tiles narrow to one fixed 40px head row); hover a sparkline for the value and time of the nearest point. A long text metric clamps to two lines with a More button in the tile head that shows the full text.

The program runs with your rights, outside any sandbox. Approve only what you read.

## The bundled host-metrics collector

Every install ships `templates/metric-collector/host-metrics` (python3 standard library only): the 1-min load, RAM, the root disk, swap (used percent, and the swap-out rate over the previous poll from the `pswpout` counter) and, when `nvidia-smi` is present, the GPU, with a verdict tile (`ok`/`hold`/`bad`), a reason and hysteresis thresholds in `manifest.json`. Five tiles are always on (verdict, load, RAM used, disk free, swap used), the rest are `default: false`. On macOS, RAM and swap come from `sysctl` and `vm_stat`: RAM used is app memory, wired and compressed (the Memory Used of Activity Monitor), and the swap-out rate reads the `Swapouts` counter. macOS makes swap files on demand, so the used share of swap is shown there but does not count for the verdict; the swap-out rate does. A missing `nvidia-smi`, or a machine with neither `/proc` nor these tools, means null values, never a failed poll.

The `host_load` agent tool reads this collector's cached poll; when the collector gives nothing usable (missing, unapproved or disabled) a built-in probe answers instead under `status: "fallback"` (see Roles and tools in `docs/ARCHITECTURE.md`): the 1/5/15-min load and the core count from `os.loadavg()` and `os.cpus()` (load1, load5, load15, cores, core_load), with the verdict scaled the same way the collector scales its load (1-min load as a percent of the cores, warn at 125, bad at 200, the shipped thresholds, no hysteresis). A `stale` collector stays silent as before: no probe there.

At server start (after the collector config is read) Jarvis seeds it into `paths.sourcesDir`:

- Fresh install: the folder is copied from the template, the copy is verified against the template's hash, the approval record is written and the shipped script hash is stored in `$DATA/metric-collector-seeds.json`, outside the folder.
- The folder stays where the user puts it: a deleted folder is never reseeded (the marker survives the folder), and a folder whose script hash no longer equals the shipped one is never overwritten. An edited program shows as changed in the dialog; an edited manifest stays approved.
- An unreadable marker file is quarantined as `metric-collector-seeds.json.bad` next to itself and read as unknown, never as fresh: no folder is seeded on that start or any later one, so a corrupt marker cannot resurrect a deleted one.
- The approval record is written only by a seed or an upgrade, never repaired at start: an approval the user removed stays removed. A crash between the approval and the marker write heals itself: with the folder at the template hash and the approval recorded, the next start writes the missing marker.
- Upgrade: a folder still at the shipped hash (the user never touched the program) is silently replaced with the new template and re-approved; the on-disk `manifest.json` is kept, because it holds the user's tuning and the pin does not cover it.
- Turning the collector off (Runs: Nowhere, or the workspace list) survives restarts like any other choice; the seed never re-enables anything.
- `JARVIS_SEED_COLLECTORS=0` skips all of it (test servers set it).

## HTTP endpoints

All under `/api/metric-collectors`, loopback only; the PATCH and POST routes take same-origin JSON.

| Route | What |
|---|---|
| `GET /?ws=` | The folder list with approval states and proposals. Fields of each row and of the answer: see the list under the table |
| `GET /metrics?name=` | The metrics of one collector from its newest good sample: `id`, `label`, `description`, plus the sample's `value`, `unit`, `group`, `hint`, `state`, `text` and `headline` flag next to the collector's own default and the stored show mode. Empty when it never ran |
| `GET /hist?ws=&name=&id=` | The downsampled history of one metric as `[atMs, value]` pairs, oldest first, numbers only (the shape a sparkline gets). 400 a bad name or id, 404 an unknown workspace or collector, `[]` when the metric has no numeric sample |
| `GET /files?name=&hash=` | The file texts for an approval card, at most 400 lines and 64 KB per file; a truncated entry also carries `totalLines` (for "Showing 400 of N lines") |
| `GET /details?name=` | Read-only details: manifest text with env values masked, file names, approval state |
| `GET /screenshot?name=` | The one screenshot of a collector, or 404 |
| `GET /ui?ws=` / `PATCH /ui` | The Metrics panel layout of one workspace (`metrics-ui.json`), seeded at first open |
| `PATCH /enabled` | `{ws, metricCollectors}`: the collector list of one workspace |
| `PATCH /settings` | `{name, showMode?, globalEnabled?}`: the show mode per metric (`showMode`) and the Runs control (`globalEnabled`: `true` = Everywhere, `false` = Nowhere, `'per-workspace'` = clear the override; the workspace lists are kept) |
| `PATCH /config` | `{name, label?, description?, pollS?, timeoutS?, env?}`: edits `manifest.json`; the approval pin (the program hash) does not move. An empty `label` removes the field, so the UI shows the name again. A refused value is named in plain words ("Poll every is 0. Allowed: a number of seconds from 1 to 3600."), never the raw manifest key |
| `POST /approve` / `POST /reject` | The user's decision on a folder or proposal |
| `POST /poll` | `{name}`: forces one out-of-schedule poll of one collector (the detail head's **Sync now**). The answer waits for this collector's own poll only, never for the other due collectors; a poll already in flight is awaited, never started twice. 400 a bad name, 404 an unknown collector, 409 one that is not approved or that no workspace runs |

Fields of the `GET /?ws=` answer:

- Every row carries `runs` (the Runs control: `everywhere`, `per-workspace` or `nowhere`), `globalEnabled` (false only when Nowhere) and `dependents` (`{count, names}`, only when a pipeline of the scope names it).
- With `ws` a row also carries `fail` (the last failed poll there, null when the last poll was good) and `live` (the compact live view there; null when the collector is not shown in that workspace).
- `live` is `{state, at?, failAt?, err?, restored?, script}`, and when the collector has metrics also `rows` and `verdict`: `rows` is `[{id, label, value, state}]` of the collector's own metric rows, `verdict` the worst row state, the same reading `pool_autoscale` takes, so the Pipelines dialog's metric-targets picker reads live values from this one payload with no per-collector fetch.
- The answer also carries `limits` (`minPollS`, `maxPollS`, `minTimeoutS`, `maxTimeoutS`), the bounds the dialog's field checks quote.

With the feature enabled and no collector shown, the Metrics panel is published with an empty `sources` list, so the panel renders its stub: "No collectors yet." with an **Open collectors dialog** button; `enabled: false` still means no panel at all.

## Location rules and security

- Location rules as for runner sources: after `realpath` the server refuses a collector whose folder or `command` file is inside a notes folder, a project folder, `$DATA/worktrees` or `$DATA/workspaces`; the same rules apply to `cwd`, `args` entries and absolute `env.set` values.
- The program is deterministic and read-only: no LLM call, no `claude` process (a `claude` command is refused), no change to the system it reads.
- Env: the same minimal base as a runner source, plus `env.pass` names and `env.set` values. `ANTHROPIC_*` and `CLAUDE*` are refused; loader and interpreter variables are refused in `env.set`.
- Self-contained folder: plain files only, no symlinks, no `.venv` or `node_modules`, file count and size capped by the folder limits of the runners config. A `__pycache__` folder or `.pyc` file does not count: the hash never sees it, so a Python bytecode cache left in the folder does not void the approval, and a command or args entry that resolves to one is refused (approved code must always be what the hash pinned).

## Testing

```bash
node bin/jarvis.mjs metric-collector-check <folder>
```

It validates the manifest, runs the program once as the server does, validates the output and prints the metrics by group with the warnings. It skips the location rules and the approval; the server checks both.
