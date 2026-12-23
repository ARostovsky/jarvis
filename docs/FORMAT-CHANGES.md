# Format changes

Three files you write carry a format version:

- a pipeline spec (`version`)
- a runner source `manifest.json` (`schema`)
- a metric collector `manifest.json` (`schema`)

This file lists every breaking change of those formats and how to migrate by hand.

## Policy

- The version is a positive integer, one counter per format. It is not a semver and not the version of your pipeline or runner source.
- A missing `version` field of a pipeline spec reads as 1. A `manifest.json` must state its `schema` field.
- Jarvis bumps a version only for a breaking change:
  - a field removed or renamed
  - a required field added
  - a field that means something else
- Adding an optional field is not a bump. These stayed in version 1:
  - the `checks` key of a spec
  - the `fields` member of runner source output
  - the optional pipeline keys `arbiter`, `escalate.to`, `escalate.rules` and `pool_autoscale`
  - a spec `pool` that may be left out for the config default
- Jarvis never rewrites your file and has no automatic migration. When a file is older than Jarvis writes:
  - `jarvis pipeline-check`, `jarvis runner-check` and `jarvis metric-collector-check` print what changed since your version
  - a pipeline or runner source start prints the same as a warning
  - a metric collector manifest older than the version Jarvis writes is warned about the same way
  - you migrate by hand, then set the new version in the file
- A file older than the versions Jarvis still reads is refused with the changes since it. A file newer than Jarvis knows is refused: update Jarvis, or write the file in the version it knows.
- A pipeline run keeps the spec version it started with (event log `pipeline_started`), shown as a `spec vN` chip in its panel when that is older than the current one. A runner source approval records the manifest version it was approved with.
- Entries below carry the text Jarvis prints (summary and migration steps). A test compares them with `src/formats.ts`.

## Current versions

| Format | Field | Version |
|---|---|---|
| Pipeline spec | `version` | 2 |
| Runner manifest | `schema` | 1 |
| Metric collector manifest | `schema` | 1 |

The pipeline spec is at version 2; the two manifests are at version 1.

The next breaking change updates this file:

1. Bump the version in the table above.
2. Add a section below, newest first, titled `## Spec N (from N-1)` for the pipeline spec or `## Manifest N (from N-1)` for a runner or metric collector manifest.
3. In that section write the one-line summary, then one `- [ ] step` line per migration step, the same words as the `migrate` list in `src/formats.ts`.
4. Last, add the line "Set `version: N`" (`schema: N` for a manifest) once done.
5. Before and after snippets belong in that section only.

## Version 2 of the pipeline spec

These optional additions changed nothing about the version:

- `ticketFrom`: an optional spec field, a literal prefix string of 1 to 60 chars with no `:` in it. A title that starts with the prefix carries as its ticket the text before the first `:`. A version 2 file without the field parses with the plain ticket rules (the id and link rules of the ticket column).
- `pool_autoscale` grows the optional fields `on_shrink` and `on_grow`: whole numbers of 0 or more, default 1 each. A `shrink` tick lowers the pool by `on_shrink` per tick, not to `min` at once; a `grow` tick raises it by `on_grow`, not by 1. A version 2 file without the fields parses and scales with those defaults.
- A `pool_autoscale` metrics entry accepts only `{ name, actionRow }`; the plain collector-name form is not accepted. A version 2 file with a plain entry fails parse at `pool_autoscale.metrics.N` with `Invalid input: expected object, received string`. Fix: replace the plain entry with its action-row object, `{ name: <collector>, actionRow: <row id or label>}`.

## Spec 2 (from 1)

step agents and intake agents name a squad role instead of a model

- [ ] replace `model` under every step agent and the intake agent with `role`, a role id of the squad of the workspace (searcher, coder, reviewer, vision, planner or a custom one)
- [ ] keep `effort` at low, medium or high: xhigh and max are gone (a connection effort map translates them)
- [ ] set the version to 2

Before:

```yaml
steps:
  code:
    agent: {name: code, model: sonnet, effort: medium}
```

After:

```yaml
steps:
  code:
    agent: {name: code, role: coder}
```

The `budget_usd` field is unchanged: it pauses the pipeline on the computed cost of the step agents.

- Models without pricing cost $0 and never reach it.
- The built-in Anthropic login's real dollars do count.

Set `version: 2` once done.
