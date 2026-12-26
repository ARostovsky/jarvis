# Runner source examples

Three runnable runner sources. Each folder has a `manifest.json` and a program. Check one the way the server runs it, from the Jarvis repo root:

```bash
node bin/jarvis.mjs runner-check templates/runner-source/examples/json-file job-1
node bin/jarvis.mjs runner-check templates/runner-source/examples/http-up example.com
node bin/jarvis.mjs runner-check templates/runner-source/examples/github-prs 1   # set GITHUB_REPO in its manifest to a repo you can read first
```

Each ends with `OK` when manifest, argv, output and (with `slow_fields`) the slow run are valid.

| Folder | Shows |
|---|---|
| `http-up/` | Smallest case: a shell script and `curl`, one row per host |
| `json-file/` | State map, progress, `slow_fields` (`--fields cost`), per-id `error`, a whole-run `error` |
| `github-prs/` | Real-world runner source: `gh api graphql`, `env.set` for the repo, `errorKind` from error text |

The contract is in [`../SKILL.md`](../SKILL.md) and [`docs/RUNNERS.md`](../../../docs/RUNNERS.md). To use one as your own runner source, copy the folder, rename it and the manifest `name`, and change the code.

`json-file/` also shows batch mode: its program already reads any number of ids from argv and prints one row per id, so a copy with `"batch": true`, `"batchPollS": 30` and `"args": ["{ids}"]` in the manifest is a batch runner source (one program run per sweep for every due id, see the `batch` entry in [`../schema.json`](../schema.json)).

A `screenshot.png` in a runner source folder is optional. A builder agent cannot make one: rows reach the panel only through the arbiter tool `watch_runners` (see the `screenshot` entry in `../schema.json`). The image file is hashed, so changing it needs re-approval.
