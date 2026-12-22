# Format changes

Three files you write carry a format version: a pipeline spec (`version`), a runner source `manifest.json` (`schema`) and a metric collector `manifest.json` (`schema`). This file lists every breaking change of those formats and how to migrate by hand.

## Policy

- The version is a positive integer, one counter per format. It is not a semver and not the version of your pipeline or runner source.
- A missing `version` field of a pipeline spec reads as 1. A `manifest.json` must state its `schema` field.
- Jarvis bumps a version only for a breaking change: a field removed or renamed, a required field added, or a field that means something else. Adding an optional field is not a bump (the `checks` key of a spec and the `fields` member of runner source output stayed in version 1, and so did the optional pipeline keys `arbiter`, `escalate.to` and `pool_autoscale`, and a spec `pool` that may be left out for the config default).
- Jarvis never rewrites your file and has no automatic migration. When a file is older than Jarvis writes, `jarvis pipeline-check`, `jarvis runner-check` and `jarvis metric-collector-check` print what changed since your version; a pipeline or runner source start prints the same as a warning, and a metric collector manifest older than the version Jarvis writes is warned about the same way. You migrate by hand, then set the new version in the file.
- A file older than the versions Jarvis still reads is refused with the changes since it. A file newer than Jarvis knows is refused: update Jarvis, or write the file in the version it knows.
- A pipeline run keeps the spec version it started with (event log `pipeline_started`), shown as a `spec vN` chip in its panel when that is older than the current one. A runner source approval records the manifest version it was approved with.
- Entries below carry the text Jarvis prints (summary and migration steps). A test compares them with `src/formats.ts`.

## Current versions

| Format | Field | Version |
|---|---|---|
| Pipeline spec | `version` | 2 |
| Runner manifest | `schema` | 1 |
| Metric collector manifest | `schema` | 1 |

The pipeline spec is at version 2; the two manifests are at version 1. The next breaking change adds a section here, newest first, titled `## Spec N (from N-1)` for the pipeline spec or `## Manifest N (from N-1)` for a runner or metric collector manifest: the one-line summary, then one `- [ ] step` line per migration step (the same words as the `migrate` list in `src/formats.ts`), and last the line "Set `version: N`" (`schema: N` for a manifest) once done. Before and after snippets belong here only.

## Within version 2

22-12-2026: a spec grows the optional field `ticketFrom` (a literal prefix string of 1 to 60 chars, no `:` in it): a title that starts with the prefix carries as its ticket the text before the first `:`. There is no version bump: a version 2 file without the field parses and behaves as before (the id and link rules of the ticket column).

22-12-2026: `pool_autoscale` grows the optional fields `on_shrink` and `on_grow` (whole numbers of 0 or more, default 1 each): `shrink` lowers the pool by `on_shrink` per tick instead of dropping it to `min` at once, and `grow` raises it by `on_grow` instead of by 1. There is no version bump: a version 2 file without the fields parses and scales as before with the defaults.

22-12-2026: a `pool_autoscale` metrics entry accepts only `{ name, actionRow }`; the plain collector-name form is removed. There is no version bump: a version 2 file without plain entries parses as before. When a version 2 file fails parse at `pool_autoscale.metrics.N` with `Invalid input: expected object, received string`, replace the plain entry with its action-row object: `{ name: <collector>, actionRow: <row id or label>}`.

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

The `budget_usd` field is unchanged: it pauses the pipeline on the computed cost of the step agents (models without pricing cost $0 and never reach it; the built-in Anthropic login's real dollars do count).

Set `version: 2` once done.

