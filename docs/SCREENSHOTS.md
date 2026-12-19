# Screenshots

How the UI pngs are taken. The specs live in `scripts/` (one per UI area), run through one shared Playwright config and are never part of the gates: `npm run check`, `npm test` and `npm run e2e` do not see them (the e2e config keeps `testDir: 'e2e'`).

## Commands

| Command | What it does |
| --- | --- |
| `npm run shots` | Retakes every `@docs` png straight into `docs/screenshots`, one server per area, areas sequential. Afterwards `git diff` shows exactly which pngs moved; a human reviews them before commit. |
| `SHOTS_DIR=<folder> npm run shots:<area>` | One area into an explicit folder: a scratch dir while iterating, or `docs/screenshots` to retake just that area. |

Areas: `connections`, `squads`, `misc` (chrome bits: menus, status strip, setup dialogs), `panels`, `app` (whole-app views: hero, an agent log, the node menu, a folded team), `pins` (the pin orbit around Jarvis), `states` (the design backlog of raw dialog states), `ux` (the 43-shot layout self-check, outside the convention below).

`SHOTS_DIR` is explicit and required for the per-area aliases. Without it every test skips, no server starts and nothing is written, so no gate or stray invocation can ever produce a png.

## Ports

Every invocation starts one fake-SDK server on `E2E_PORT` (default 7798, the e2e gate's base). Set `E2E_PORT` (for example 4740 and up) whenever anything else runs concurrently, and run one Playwright process at a time: the config is one worker, one server.

## The two audiences

- **Docs shots.** Polished, committed in `docs/screenshots/`, referenced from `docs/*.md`. Their tests carry the `@docs` tag in the title, and `npm run shots` retakes exactly these. The png keeps the file name the docs prose references.
- **Design states.** Raw states from a mockup round, never referenced by prose. Their tests carry no tag. They live in the notes workspace (`jarvis-notes/workspaces/jarvis-connection-refactoring-riga/shared/states/`), not in the repo: point `SHOTS_DIR` at a scratch dir or that folder, never at `docs/`. `npm run shots` cannot write them (no states test is `@docs`). They may go stale; that is accepted.

## Naming

- Spec: `scripts/<area>-shots.spec.ts`, the area a lowercase slug of the dialog or panel. A genuinely new dialog or panel gets a new spec, one alias line in `package.json` and one line in the command table above.
- Test title: `<png-name>.png: <what the shot shows>`, plus ` @docs` for docs shots.
- A design state gets a descriptive `<topic>-<state>.png`.

## Definition of done for a UI change

1. The owning area spec pins the change with DOM assertions: an `expect()` before every screenshot, on the elements the change touched. Nothing in the repo reads png bytes.
2. `npm run shots` (or the area alias) retakes the pngs, and the changed pngs are committed together with the code in the same change.
3. Docs prose that references a renamed or retaken png is updated in the same change.
4. No png is committed that no spec can reproduce.
