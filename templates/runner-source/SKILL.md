---
name: runner-source
description: 'Build a runner source for a kind of long job (CI runs, Kubernetes jobs, training, deploys): a small deterministic, read-only program that prints the status of ONE item as JSON, so Jarvis shows it in a panel and nobody polls it by hand. Use when asked to make a runner or status view for X.'
---

# Build a runner source

A runner source is a folder with `manifest.json` and a small program. Jarvis starts one runner per watched item. The runner prints one JSON object with the state of that item. `<jarvis repo>` is the folder that holds `bin/jarvis.mjs`.

The rules for `manifest.json` are in `<jarvis repo>/templates/runner-source/schema.json`. Every property there has a title, a description and its allowed values. Read it, do not copy it. A manifest that breaks a rule is refused with a plain message that names the field. Start from `manifest.example.json` and the closest folder in `examples/`. More detail: `<jarvis repo>/docs/RUNNERS.md`.

## What the program does

- It gets the item id as an argument, runs without a shell, and prints exactly one JSON object to stdout, exit 0. Logs go to stderr. Bad JSON, a non-zero exit or a timeout fails the check; the last stderr line is the error.
- Output: `{"schema": 1, "checked": "<ISO UTC>", "rows": [{"id": "run-42", "state": "running", "label": "Deploy run 42", "detail": "...", "step": "...", "progress": {"done": 3, "total": 7}, "startedAt": "<ISO UTC>", "finishedAt": null, "link": "https://...", "costUsd": 12.4}]}`
- One row for the asked id. `state` is one of queued, running, waiting (a person is needed), done, failed, stopped, unknown. Anything else becomes unknown.
- Print times as ISO 8601 UTC with `Z`, never a duration. `link` is http(s) only. Put a failure of this one id into the row `error`.
- A failure of the whole run (login, network): top-level `error` plus `errorKind` (auth, network or other), `rows` may be empty. Exit non-zero only on a bug.
- Slow numbers (cost, totals from logs) can be refreshed less often: the program then accepts `--fields <names>` and prints only `id` and those fields. See the slow fields entry in schema.json.
- Cancel is optional and the only call that changes a job. Add it only when the task asks for it; see its entry in schema.json and `runner_example.py`.
- When one call can read many items at once (one API page, one directory listing), the manifest can turn the per-item calls into one program run per poll round that carries every due id and prints one row per id: read the sweep entries in schema.json before using that form, and use it only when the task names many items of one kind.

## Hard rules

- Deterministic: no LLM, no agent, no `claude` anywhere in the status path.
- Read-only: never start, stop, retry or log in. On a login failure print the top-level `error`.
- No secrets in output, manifest or code. Credentials come from the user's existing login or from variables the manifest passes through.
- No user or project values in the code (repo, namespace, URL): they go to the fixed variables of the manifest.
- Self-contained folder: plain files, no symlinks, no `.venv` or `node_modules`, `__pycache__` folders and `.pyc` files are skipped by the hash, at most 50 files and 1 MB. Pin dependencies (`uv run --no-project --with <pkg>==<ver>`).
- Build it in `<your worktree>/runner-sources/<name>/`, never inside a notes or project folder. Do not install it; only the user approves it in Jarvis.

## Steps

1. Find out how status is read today (notes, scripts, CLI, API, dashboard): two real item ids, where state, step, progress, times, link and cost come from, which login or VPN is needed, how long one check takes. Ask which numbers are slow and how often they need a refresh (default 30 min).
2. Map every source state to the seven states. A "completed" run with a failed part is `failed`; name the part in `detail`. Never guess: unmapped is unknown.
3. Write the program and `manifest.json`. Choose a strict id rule: it is your input check. Use oneshot unless the program must keep running (daemon).
4. Test on real items: `node <jarvis repo>/bin/jarvis.mjs runner-check <folder> <id>` with a finished item, a running one, a bogus id. Fix until it ends with OK and compare state, step and link with what the user sees.
5. Report: the VERDICT line, the folder path, the source name, the `runner-check` output, the state map and the prerequisites. The arbiter then calls `propose_runner_source` and the user approves the card.

## Pitfalls

- Logs or progress bars on stdout break the JSON. Use stderr.
- A program file without the exec bit fails with EACCES: call it through `sh`, `python3` or `node`.
- A `screenshot` is optional and only displayed (see its entry in schema.json); a builder agent cannot make one, because rows reach the panel only through the arbiter tool `watch_runners`.
- Never put the id into a shell string or hand-built JSON unless the id rule forbids quotes and backslashes.
