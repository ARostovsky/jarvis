---
name: metric-collector
description: 'Build a metric collector for a system whose health is a set of numbers and verdicts (a cluster, a web service, a queue, a cache): a small deterministic, read-only program that prints the current metrics as JSON, so Jarvis shows them as cards with graphs in the Metrics panel and nobody has to poll them. Use when asked to "make a metrics view / metric collector for X". For things with ids and a lifecycle use the runner-source skill instead.'
---

# Build a metric collector

A metric collector is a folder with `manifest.json` and a small program. Jarvis runs the program on a timer, with no arguments, and reads one JSON object from its stdout: the current value of every metric. Jarvis keeps the history and draws it. `<jarvis repo>` is the folder that holds `bin/jarvis.mjs`.

The rules for `manifest.json` are in `<jarvis repo>/templates/metric-collector/schema.json`. Every property there has a title, a description and its allowed values. Read it, do not copy it. A manifest that breaks a rule is refused with a plain message that names the field. Start from `manifest.example.json` and the closest folder in `examples/`.

## What the program prints

- It runs without a shell and with no arguments, prints exactly one JSON object to stdout and exits 0. Logs go to stderr. Bad JSON, a non-zero exit, a timeout or output over 2 MB fails the poll; the last stderr line (300 chars) becomes the error on the card, and the last good values stay, marked failed.
- Output: `{"schema": 1, "checked": "<ISO UTC>", "metrics": [{"id": "inflight", "label": "Requests in flight", "group": "Load", "value": 41, "always": true}, {"id": "cache", "label": "Cache hit rate", "group": "Cache", "value": 72.5, "unit": "%", "range": [0, 100]}, {"id": "verdict", "label": "Verdict", "value": "hold", "state": "warn"}, {"id": "reason", "label": "Reason", "value": "queue is growing", "text": true}]}`
- Next to the numbers always include `{"id": "verdict", "label": "Verdict", "value": "ok"|"hold"|"bad", "state": "ok"|"warn"|"bad"}` and `{"id": "reason", "label": "Reason", "value": "<short line naming the metrics that tripped>", "text": true}`. The verdict aggregates explicit numeric thresholds over the numeric metrics; the reason explains it ("root disk 92%", "all good").
- One metric per number a person looks at. `id` is required, `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`, unique, and stable: the history is stored per id. `label` is required, at most 80 characters, one or two words (units and thresholds do not belong in it).
- `value` is a finite number, a short text, or `null` for "could not read it this time" (never 0: 0 draws a false drop); a missing optional tool (like nvidia-smi) means null and exit 0, not a failed poll. `group` (max 60) is the card section; `unit` (max 16) goes after the number; `state` is ok, warn or bad and colors the value; `range` is `[min, max]` and fixes the graph scale; `text: true` shows a sentence as plain text; `default: false` hides the metric until the user shows it; `always: true` stops the user hiding it; `hint` (max 300) is the tooltip sentence; `headline: true` on one numeric row makes it the headline value of the collectors dialog's live strip (without a mark the first shown numeric metric headlines).
- At most 200 metrics, in group order (a group appears where its first metric is). Unknown fields are ignored with a warning. No secrets in the output: it is kept in a log for 24 hours.

## Hard rules

- Deterministic and read-only: no LLM, no agent, no `claude`. Never start, stop, scale or change anything in the system you read.
- No secrets in the output, in `manifest.json` or in the code. Credentials come from the user's existing login or config.
- No user or project values in the code (cluster, namespace, URL): they go to the fixed variables of the manifest. No personal paths in the committed files, no busy loops.
- Self-contained folder: plain files, no symlinks, no `.venv` or `node_modules`, `__pycache__` folders and `.pyc` files are skipped by the hash, at most 50 files and 1 MB. Pin dependencies (`uv run --no-project --with <pkg>==<version>`).
- Build it in `<your worktree>/metric-collectors/<name>/`, never inside a notes or project folder. Do not install it; only the user approves it in Jarvis.

## Steps

1. Find out how the numbers are read today (notes, scripts, a CLI, a metrics endpoint, a status file): which numbers matter, their unit, their normal range, which are secondary, what login or VPN is needed. Ask which one or two metrics must never be hidden (metrics show by default; `always: true` only stops the user hiding that tile) if that is not clear.
2. Choose the metrics and 3 to 7 groups. Keep the always-on set small (4 to 8 tiles). Mark the one or two that tell "is it fine" as `always: true`, the secondary ones `default: false` or drop them; no long tail of secondary tiles. Pick explicit numeric warn and bad thresholds for the verdict.
3. Write the program (`metric_collector_example.py` or any language) and `manifest.json` from `manifest.example.json`. Print `null` for what you could not read; exit non-zero with a clear last stderr line when the whole read fails.
4. Test on the real system: `node <jarvis repo>/bin/jarvis.mjs metric-collector-check <folder>`. Fix until it ends with OK, then compare the values by hand with the source of truth. Assert the verdict thresholds in self-checks: boundary cases, a single metric tripping, several at once, null inputs ignored.
5. Report: the VERDICT line, the folder path, the collector name, the `metric-collector-check` output, the metrics with group and unit, and the prerequisites. The arbiter then calls `propose_metric_collector` and only the user approves the card. A re-proposed collector with the same name appears as an approval card in the chat and, in the Metric collectors dialog, as a proposal row next to the installed one; after the user approves again, the staged copy replaces the installed collector.

## Pitfalls

- Keep ids stable and labels short. Renaming an id starts a new history.
- One scrape per poll. For a rate, keep the last reading outside the folder (`$XDG_CACHE_HOME/<name>/state.json`): the folder is hashed and read-only for the approval.
- A program file without the exec bit fails with EACCES: call it through `sh`, `python3` or `node`.
- `metric-collector-check` skips the location rules and the approval: a folder inside a project, a notes folder or a worktree is refused later by the server.
