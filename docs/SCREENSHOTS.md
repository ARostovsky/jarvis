# Screenshots

How the UI pngs are taken. The specs live in `scripts/shots/` (one per UI area), run through one shared Playwright config and are never part of the gates: `npm run check`, `npm test` and `npm run e2e` do not see them (the e2e config keeps `testDir: 'e2e'`).

## Commands

| Command | What it does |
| --- | --- |
| `npm run shots` | Retakes every `@docs` png straight into `docs/screenshots`, one server per area, areas sequential. Afterwards `git diff` shows exactly which pngs moved; a human reviews them before commit. |
| `SHOTS_DIR=<folder> npm run shots:<area>` | One area into an explicit folder: a scratch dir while iterating, or `docs/screenshots` to retake just that area. |

Areas, one row per area. Every row runs through its alias with `SHOTS_DIR=<folder>` set; the spec is `scripts/shots/<area>-shots.spec.ts`. "Tests" is the number of `test()` blocks in the spec; a test can shoot more than one png.

| Area | Command | Tests | Covers |
| --- | --- | --- | --- |
| `connections` | `npm run shots:connections` | 2 | the Connections dialog and its login pane |
| `squads` | `npm run shots:squads` | 9 | the squads list and squad edit dialogs with their popovers and error cards |
| `misc` | `npm run shots:misc` | 4 | chrome bits: menus, status strip, setup dialogs |
| `panels` | `npm run shots:panels` | 6 | the panel columns popover, the pipeline panels, the checks and queue columns, the controls |
| `app` | `npm run shots:app` | 4 | whole-app views: hero, an agent log, the node menu, a folded team |
| `pins` | `npm run shots:pins` | 1 | the pin orbit around Jarvis |
| `states` | `npm run shots:states` | 18 | the design backlog of raw dialog states |
| `chips` | `npm run shots:chips` | 12 | the state-chip corpus gallery with its consistency audit |
| `ux` | `npm run shots:ux` | 12 | the 43-shot layout self-check, outside the convention below |
| `buttons` | `npm run shots:buttons` | 13 | the gallery of every button group, with the frame invariants asserted before each shot |
| `connstyle` | `npm run shots:connstyle` | 7 | the form-sections gallery of the five scoped dialogs, with the canonical invariants asserted |
| `frames` | `npm run shots:frames` | 15 | the dialog frame kit: the head, footer, close cross, dim guard and width rule of every `<dialog>`, with the frame invariants asserted |
| `rows` | `npm run shots:rows` | 6 | the panel list rows gallery, jobs wide and narrow, pipeline and the Runners Jobs tab, with the one-line-per-run invariants asserted |
| `popovers` | `npm run shots:popovers` | 10 | the guard gallery of the anchored menus and the panel and dialog popovers, with the shared frame rules asserted in the DOM: opaque fill tokens, pinned z tiers, one padding and item height per menu; the tooltips corpus stays separate, the surfaces differ in geometry by design, the spec pins the shared rules only |
| `tooltips` | `npm run shots:tooltips` | 5 | the live tooltip surfaces: the panel divider's row-count bubble, the connections cache card below and above its row, the sparkline value tip, with the tier invariants asserted in the DOM: paint and radius from the tokens, one padding per family, pointer-events none; the native title hints are pinned as DOM invariants, never shot |
| `empties` | `npm run shots:empties` | 14 | the no-data corpus gallery: the first-run page, the empty dialog lists, the panel stubs and the no-hit searches, with one font-size, weight and color per empty tier asserted in the DOM and swept in the CSS |
| `labels` | `npm run shots:labels` | 16 | every text label outside the five connstyle dialogs: panel titles, column headers, toolbar labels, tile captions, field labels, status and legend text, with one computed size/weight/colour per tier, the tier geometry and a no-raw-hex sweep over the label rules asserted |
| `loading` | `npm run shots:loading` | 14 | every busy and in-flight surface held open by gated routes, with the spinner, strip and list tier invariants asserted in the DOM |
| `scroll` | `npm run shots:scroll` | 10 | every scrollable surface with its tier asserted in the DOM and swept in the CSS: the global thin bar, the hidden-bar mockup bodies, the squad-edit 8px webkit bar and the stable panel gutter |
| `icons` | `npm run shots:icons` | 10 | the icon corpus: the gear and dialog cross of the 32px chrome slots, the small toast and panel crosses, the text crosses of the jobs and connections rows, the archive chevron, the Show-mode eye, the tab badge and the data-URI select chevron, with one glyph size, slot and actual stroke weight per tier, the cross ink centred, the --icon-* token reads and a no-raw-hex-or-size sweep over the icon rules asserted |
| `focus` | `npm run shots:focus` | 13 | the interaction states: the keyboard focus ring of every focus family, the hover tints of menus, rows, chips and buttons, the send press and the disabled looks, with the one ring triple, the documented offset set, the three field-focus looks and a no-raw-hex sweep over the state rules asserted |

The corpus galleries from `connstyle` on are never `@docs`: their pngs live in the notes gallery, not in `docs/`.

`SHOTS_DIR` is explicit and required for the per-area aliases. Without it every test skips, no server starts and nothing is written, so no gate or stray invocation can ever produce a png.

## Ports

Every invocation starts one fake-SDK server on `E2E_PORT` (default 7798, the e2e gate's base). Set `E2E_PORT` (for example 4740 and up) whenever anything else runs concurrently, and run one Playwright process at a time: the config is one worker, one server.

## The two audiences

- **Docs shots.** Polished, committed in `docs/screenshots/`, referenced from `docs/*.md`. Their tests carry the `@docs` tag in the title, and `npm run shots` retakes exactly these. The png keeps the file name the docs prose references.
- **Design states.** Raw states from a mockup round, never referenced by prose. Their tests carry no tag. They live in the notes workspace (`jarvis-notes/workspaces/jarvis-connection-refactoring-riga/shared/states/`), not in the repo: point `SHOTS_DIR` at a scratch dir or that folder, never at `docs/`. `npm run shots` cannot write them (no states test is `@docs`). They may go stale; that is accepted.

## Naming

- Spec: `scripts/shots/<area>-shots.spec.ts`, the area a lowercase slug of the dialog or panel. A genuinely new dialog or panel gets a new spec, one alias line in `package.json` and one row in the areas table above.
- Test title: `<png-name>.png: <what the shot shows>`, plus ` @docs` for docs shots.
- A design state gets a descriptive `<topic>-<state>.png`.

## Definition of done for a UI change

1. The owning area spec pins the change with DOM assertions: an `expect()` before every screenshot, on the elements the change touched. Nothing in the repo reads png bytes.
2. `npm run shots` (or the area alias) retakes the pngs, and the changed pngs are committed together with the code in the same change.
3. Docs prose that references a renamed or retaken png is updated in the same change.
4. No png is committed that no spec can reproduce.
