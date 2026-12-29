# Screenshots

The UI pngs are taken by Playwright specs in `scripts/shots/`, one spec per UI area, run through one shared config (`scripts/shots/shots.config.ts`). They are never part of the gates: `npm run check`, `npm test` and `npm run e2e` do not see them, because the e2e config keeps `testDir: 'e2e'`.

Contents:

- [Commands](#commands)
- [Areas](#areas)
- [Suite rules](#suite-rules)
- [Live shots](#live-shots)
- [How a live run differs from a fake-SDK run](#how-a-live-run-differs-from-a-fake-sdk-run)
- [The two audiences](#the-two-audiences)
- [Naming](#naming)
- [Definition of done for a UI change](#definition-of-done-for-a-ui-change)

## Commands

| Command | What it does |
| --- | --- |
| `npm run shots` | Retakes every `@docs` png straight into `docs/screenshots`: the `@docs` tests of the area specs (connections, squads, misc), then the whole docs family through `shots:docs`. One server per spec file, sequential. Afterwards `git diff` shows exactly which pngs moved; a human reviews them before commit. |
| `SHOTS_DIR=<folder> npm run shots:docs` | The docs family (`scripts/shots/docs/`): every committed image of `docs/screenshots` under its exact name, so the md references stay valid - the flat pngs, the `showcase/`, `voice/` and `telegram/` folders and the animations. Point it at `docs/screenshots` to retake the lot in one run, or at a scratch folder to review first. The voice spec boots its own voice server, the telegram spec runs the real bridge in-process against a fake Telegram and draws the chat pictures with a mock client (`telegram-mock.html`); the animations (`demo.webp`, the two gifs) are recorded as Playwright videos and need `ffmpeg` - without it they skip with a message and every png still comes out. |
| `SHOTS_DIR=<folder> npm run shots:<area>` | One area into an explicit folder: a scratch dir while iterating, or `docs/screenshots` to retake just that area. |
| `npm run shots:metrics-dialog` | Shell wrapper (`scripts/shots/metrics-dialog-shots.sh`) around the Metric collectors spec; also has a live mode (see Live shots). |
| `npm run shots:ui-live` | Shell wrapper (`scripts/shots/ui-live-shots.sh`) for live shots of a RUNNING instance (see Live shots). |

## Areas

Every `shots:*` alias of `package.json` has a row below. "Tests" counts the top-level `test()` blocks of the spec, counted from the spec file. One test can write several pngs: a frames test shoots the head, footer and frame pngs of one dialog in a single block.

| Alias | Spec or script | Tests | Covers |
| --- | --- | --- | --- |
| `connections` | `connections-shots.spec.ts` | 2 | the Connections dialog and its login pane |
| `squads` | `squads-shots.spec.ts` | 13 | the squads list and squad edit dialogs, the Skills surfaces, popovers, error cards; the edit dialog's General tab capture belongs to the docs family (misc) |
| `misc` | `misc-shots.spec.ts` | 7 | chrome bits: menus, the pending gear dot, status strip, the Questions dialog on a permission ask, setup dialogs, the squad edit dialog of the Default squad |
| `docs` | `docs/` (9 specs) | 62 | every committed image `docs/*.md` references: the flat pngs, `showcase/`, `voice/`, `telegram/` and the animations, under their exact names; scenes seeded through the event log (`scene.ts`) |
| `panels` | `panel-shots.spec.ts` | 6 | the panel columns popover, pipeline panels, checks and queue columns, controls |
| `app` | `app-shots.spec.ts` | 4 | whole-app views: hero, an agent log, the node menu, a folded team |
| `pins` | `pins-shots.spec.ts` | 1 | the pin orbit around Jarvis |
| `states` | `states-shots.spec.ts` | 18 | the design backlog of raw dialog states |
| `chips` | `chips-shots.spec.ts` | 12 | the state-chip corpus gallery with its consistency audit |
| `ux` | `ux-shots.spec.ts` | 12 | the numbered whole-UX layout series, plus `layout-report.md` and `layout-report.json` |
| `buttons` | `buttons-shots.spec.ts` | 13 | the gallery of every button group, frame invariants asserted |
| `connstyle` | `connstyle-shots.spec.ts` | 7 | the form-sections gallery of the five scoped dialogs |
| `frames` | `frames-shots.spec.ts` | 15 | the dialog frame kit: head, footer, close cross, dim guard, width rule |
| `rows` | `rows-shots.spec.ts` | 7 | panel list rows, jobs wide and narrow, pipeline, the Runners Jobs tab |
| `popovers` | `popovers-shots.spec.ts` | 10 | anchored menus and panel and dialog popovers, shared frame rules asserted |
| `tooltips` | `tooltips-shots.spec.ts` | 6 | live tooltip surfaces, tier invariants asserted; native title hints asserted in the DOM, never shot |
| `empties` | `empties-shots.spec.ts` | 14 | the no-data corpus: first-run page, empty dialog lists, panel stubs, no-hit searches |
| `labels` | `labels-shots.spec.ts` | 16 | every text label outside the five connstyle dialogs |
| `loading` | `loading-shots.spec.ts` | 14 | every busy and in-flight surface held open by gated routes |
| `scroll` | `scroll-shots.spec.ts` | 10 | every scrollable surface with its scrollbar tier |
| `icons` | `icons-shots.spec.ts` | 9 | the icon corpus: chrome slot, crosses, chevrons, badges, the select eye |
| `focus` | `focus-shots.spec.ts` | 13 | focus rings, hover tints, the send press, the disabled looks |
| `chat` | `chat-shots.spec.ts` | 15 | log content kinds, task head, VIEW menu, context meter, composer, ask cards, error toast |
| `voice` | `voice-shots.spec.ts` | 3 | voice input states: idle mic, recording strip, cancelled tap; boots its own stub server |
| `graph` | `graph-shots.spec.ts` | 22 | the agent graph: tab badges, node statuses, fold state, the gray arc of the newest long-stopped agents with the minus handle that closes it, the core gray handle parked and the gray tail it opens, the graph after Hide idle agents, a busy lead with running moons, its cyan count and the stopped moon behind its parked gray handle, core and tag menus, pin dialog |
| `archive` | `archive-shots.spec.ts` | 8 | the archive dialogs: Settings menu, Archived workspaces, New workspace, dirty agent delete |
| `panels-extra` | `panels-extra-shots.spec.ts` | 19 | checklist panel, Metrics panel edges, Jobs panel extras, the Pipelines dialog |
| `runners-extra` | `runners-extra-shots.spec.ts` | 8 | Runners dialog and Metric collectors states the other specs skip |
| `memory` | `memory-shots.spec.ts` | 1 | the staged global promote pane in the ask dialog |
| `metrics-dialog` | `metrics-dialog-shots.sh` | 10 | every visual state of the Metric collectors dialog and the Metrics panel |
| `ui-live` | `ui-live-shots.sh` | 50 | live shots of a RUNNING instance, 12 live specs (see Live shots) |

The corpus galleries from `connstyle` on are never `@docs`: their pngs live in the notes gallery, not in `docs/`.

The `docs` family is `@docs` by definition: it retakes every committed image of `docs/screenshots` under its exact name, so the md references stay valid. The whole-app, pin and pipeline panel pngs the `panels`, `app` and `pins` specs used to carry as `@docs` now come from the docs family; those specs remain design states.

## Suite rules

- `SHOTS_DIR` is explicit and required for every alias. Without it every test skips, no server starts and nothing is written, so no gate or stray invocation can ever produce a png.
- Every capture is preceded by DOM assertions of the state it names. Nothing in the repo reads png bytes.
- Most specs end with an afterAll self-check: every png written must exist and be non-trivially sized (over 2 KB). The state-to-png mapping lands in a manifest next to the pngs: `manifest.json` for the newer specs, `manifest-<area>.json` for the older corpus specs.
- Every invocation is one Playwright worker with one fake-SDK server on `E2E_PORT` (default 7798, the e2e gate's base). A run uses more than that one port: the voice spec boots its own server at `E2E_PORT + 1000`, and panels-extra one at `E2E_PORT + 100`. Set `E2E_PORT` whenever anything runs concurrently.
- Specs share their run's server, so they force preconditions through the API, never rely on suite order, and clean up their workspaces and collectors in afterEach. Some specs additionally pin serial mode for one shared scene.

## Live shots

Live specs shoot a RUNNING Jarvis instance instead of a throwaway fake-SDK server. There are 12 of them, all named `*-live-shots.spec.ts`:

`agent-card`, `composer`, `connections-squads`, `dialogs-panels`, `metrics-dialog`, `metrics-panel`, `panel-ux`, `pipe-panel`, `pipelines`, `pipelines-manage`, `runners`, `wssetup`.

`npm run shots:ui-live` runs `scripts/shots/ui-live-shots.sh`, which runs all 12 through `scripts/shots/live-shots.config.ts`:

- `SHOTS_BASE_URL` must point at the running instance, for example `SHOTS_BASE_URL=http://localhost:7777`. Without it the run refuses to start.
- The outdir is the first argument, else `SHOTS_DIR`. With neither set the run refuses to start.
- Nothing is booted: the live config has no webServer at all, it just reuses the instance at `SHOTS_BASE_URL`. Port 7777 is allowed, unlike every test server.
- The run is strictly read-only. The specs only do what a viewer does: navigate, select rows, view tabs, scroll, open and close dialogs. No fixture is written.
- What the states are is decided by the real data, not by the specs. A state the data does not hold is skipped with the reason, not failed.
- The run writes only `live-*.png` and `manifest-live.json` into the outdir, after clearing old `live-*.png` first.
- The Playwright process is pinned to the two most idle cores and niced, so it stays out of the machine's way. The script needs at least 2 cores.

`npm run shots:metrics-dialog` has a live mode too: with `SHOTS_BASE_URL` set, the same wrapper drives only `metrics-dialog-live-shots.spec.ts` against the running instance, with the same read-only contract.

## How a live run differs from a fake-SDK run

- Fake-SDK run: Playwright boots one throwaway server (fake SDK, throwaway data dir) and the specs force every state through the API.
- Live run: no server is booted, the real instance and its real data decide what can be shot, and nothing is ever written to the server.
- The live specs are standalone on purpose: importing `e2e/helpers.ts` would pull in `playwright.config.ts`, which strips `JARVIS_*` env vars and makes throwaway XDG dirs, all wrong for a live instance whose env and data are the user's real ones. They import only `@playwright/test` and `scripts/shots/live-shots-lib.ts`.
- The live config also waits longer (15s expects, 10s actions): a live instance answers slower than a throwaway one.

## The two audiences

- **Docs shots.** Polished, committed in `docs/screenshots/`, referenced from `docs/*.md`. Their tests carry the `@docs` tag in the title, and `npm run shots` retakes exactly these. The png keeps the file name the docs prose references. Only the six areas the `shots` alias loops over carry `@docs` tags: connections, squads, misc, panels, app, pins.
- **Design states.** Raw states from a mockup round, never referenced by prose. Their tests carry no tag. They live in the notes workspace, not in the repo: point `SHOTS_DIR` at a scratch dir or that notes folder, never at `docs/`. `npm run shots` cannot write them (no states test is `@docs`). They may go stale; that is accepted.

## Naming

- Spec: `scripts/shots/<area>-shots.spec.ts`, the area a lowercase slug of the dialog or panel. A genuinely new dialog or panel gets a new spec, one alias line in `package.json` and one row in the areas table above.
- Test title: `<png-name>.png: <what the shot shows>`, plus ` @docs` for docs shots.
- A design state gets a descriptive `<topic>-<state>.png`.

## Definition of done for a UI change

1. The owning area spec pins the change with DOM assertions: an `expect()` before every screenshot, on the elements the change touched.
2. `npm run shots` (or the area alias) retakes the pngs, and the changed pngs are committed together with the code in the same change.
3. Docs prose that references a renamed or retaken png is updated in the same change.
4. No png is committed that no spec can reproduce.
