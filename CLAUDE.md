# Jarvis

Before changing anything, read `docs/ARCHITECTURE.md`: code map, event model, HTTP API, invariants and recipes.

- Check: `npm run check` (tsc, covers `e2e/`; then `check:ui`: tsc with checkJs on `public/js`; then `lint`: Biome on `public/js` and `public/css`, config `biome.jsonc`, no formatter), `npm test` and `npm run e2e` (Playwright, parallel workers, each with its own server on port 7798 + 10 per worker, a throwaway data dir and the fake SDK, no API cost). Set `E2E_PORT`, e.g. `E2E_PORT=7810 npm run e2e`, so parallel runs and worktrees do not clash (a run uses up to 8 consecutive port slots of 10, and +1000 ... +2000 for specs with extra servers); `E2E_WORKERS` (1-10) overrides the worker count; do not pass `--workers` above it, a worker without a server fails with an error. Try changes with a throwaway data dir: `XDG_DATA_HOME=/tmp/jarvis-dev PORT=7799 npm start`.
- Agent-session behavior is tested through the script commands of `e2e/fake-sdk.ts` (list in `docs/ARCHITECTURE.md`). A UI or agent-behavior change needs an e2e test.
- E2e specs run in parallel (`fullyParallel`) and the specs on one worker share its server: assert only on your own temp folders and workspaces, never on global lists. Extra servers a spec starts use `MAIN_PORT + n` (MAIN_PORT is the worker's port; offsets 1000-2000 are taken, see `playwright.config.ts`).
- Voice input is off by default; e2e and unit tests run it with `JARVIS_VOICE=1 JARVIS_VOICE_CMD="node e2e/fake-voice.ts"`, never real Python or models. The mute is stubbed too (`JARVIS_VOICE_MUTE_CMD="node e2e/fake-mute.ts <statefile>"` stands in for `wpctl`; any test server with voice on must set it). Capture is stubbed too: `JARVIS_VOICE_CAPTURE_CMD="node e2e/fake-capture.ts"` stands in for `pw-record` (tests only), so no PipeWire or microphone is needed.
- Tests never use the real API or `~/.local/share/jarvis`. CI (`.github/workflows/ci.yml`) runs check, test and e2e.
- Any test or local server run must use a throwaway `XDG_DATA_HOME` (e.g. under `/tmp`), never the real `~/.local/share/jarvis` data dir; a test run once overwrote the real `workspaces.json` registry.
- Node 24 runs `.ts` directly: erasable TypeScript only, no build step. The UI is `public/index.html` (markup), `public/css/*.css` (one `<link>` each) and native ES modules under `public/js/` (entry `js/main.js`); the server serves them as they are.
- Keep the invariants: never lose user work, event log is the source of truth, loopback only with the Origin check.
- Tests put temp dirs under one root (`npm test` and `playwright.config.ts` set `TMPDIR`, removed on exit): create them with `os.tmpdir()`, never a fixed `/tmp` path.
- Update `README.md` (users) and `docs/ARCHITECTURE.md` (developers) when behavior changes.
