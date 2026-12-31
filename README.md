[![CI](https://github.com/ARostovsky/jarvis/actions/workflows/ci.yml/badge.svg)](https://github.com/ARostovsky/jarvis/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/ARostovsky/jarvis)](https://github.com/ARostovsky/jarvis/releases)

# Jarvis

**One AI manager that runs a team of AI coding agents, and a live map where you watch them work.**

Describe a goal in plain words. Jarvis splits it into tasks, hands each to its own [Claude Code](https://claude.com/claude-code) agent, and shows the whole team on screen: who works on what, what it costs, and when someone needs your OK. Jarvis never edits code, and asks an independent read-only Opus advisor before it hands a hard decision to you.

![Jarvis splits a goal into tasks, hires agents and a lead with its own helpers, and asks for approval when needed](docs/screenshots/demo.webp)

## Quick start

Needs Linux or macOS, **Node.js 24+**, **git**, and Claude Code set up so that `claude` works in your terminal (agents reuse its login, API key or proxy).

```bash
curl -fsSL https://github.com/ARostovsky/jarvis/releases/latest/download/install.sh | sh

jarvis            # starts the server in the background, opens http://127.0.0.1:7777
```

- Installs to `~/.local/lib/jarvis/<version>/` (`JARVIS_PREFIX` changes it) and links `~/.local/bin/jarvis`; keep that folder in your `PATH`.
- Update: run the installer again, then `jarvis restart`. Rollback: `<prefix>/previous` is the version before; point `<prefix>/current` at it and restart.
- Voice input is optional. On a terminal the installer asks; without one it skips. `--voice` / `--no-voice` or `JARVIS_INSTALL_VOICE=yes|no` answer for it. Add it later with `jarvis voice-setup`. The venv is `<prefix>/voice-venv`, kept across updates ([docs/VOICE.md](docs/VOICE.md)).
- `JARVIS_VERSION=1.2.3` pins a version; `| sh -s -- --dry-run` prints the steps and writes nothing. Read the [script](install.sh) first if you like.

**From source** instead:

```bash
git clone https://github.com/ARostovsky/jarvis.git
cd jarvis
npm install
ln -s "$PWD/bin/jarvis.mjs" ~/.local/bin/jarvis   # once; any folder in your PATH works

jarvis
```

**Uninstall.** `jarvis stop`, then `rm ~/.local/bin/jarvis` and `rm -r <prefix>` (`readlink ~/.local/bin/jarvis` shows it). Your data in `~/.local/share/jarvis/` and settings in `~/.config/jarvis/` stay.

Also `jarvis stop|restart|status|logs`; foreground: `npm start`. Then click **NEW WORKSPACE**, name it, optionally give the path to your git project, and describe a goal in the Jarvis chat.


## Desktop app

An optional desktop shell for Linux, Windows and macOS: a tray icon and a window over the same UI, started from one click instead of a browser tab.

- **Download** the built assets from the [releases page](https://github.com/ARostovsky/jarvis/releases): `.deb` or `.AppImage` on Linux, `.msi` (or the NSIS setup `.exe`) on Windows, `.dmg` on macOS. For the AppImage: `chmod +x jarvis-desktop_*.AppImage`, then run it. The deb installs with your package manager.
- **Build it yourself**: see [desktop/README.md](desktop/README.md).

## Features

![Jarvis in the center, agents around it, Jarvis's chat on the right](docs/screenshots/hero.png)

- **Live map** of Jarvis and its agents, one tab per workspace.
- **Safe by default.** Every agent works in its own git worktree; you review and merge; nothing is lost silently.
- **Approvals, costs, teams.** ALLOW / DENY cards only when needed; cost per agent and workspace; leads hire helpers.
- **Squads and skills.** Each squad picks its roles and its skills from a catalog grouped by source; every role and logist runs on its own built-in tools allow-list. [Details](docs/CONNECTIONS.md)
- **Connections.** Your Anthropic login or a company gateway such as LiteLLM, per workspace: a model catalog per connection, a chip to turn a model's thinking off, and a context prompt appended to every session on that connection. [Details](docs/CONNECTIONS.md)
- **Crons.** Scheduled prompts per workspace, made and changed from chat through the `cron_create` family, listed in a Crons panel. [Details](docs/USAGE.md#panels-and-jobs)
- **Notes folder, open items, pipelines, jobs panel, metrics panel.** Shared markdown notes, specs-driven pipelines, long jobs and live system numbers with graphs, polled without tokens; the dock panels reorder by dragging their headers.
- **Runners and metric collectors.** Agents propose a runner source or a collector as files with a manifest; you approve, and the approval pins the folder's hash. [Details](docs/RUNNERS.md), [details](docs/METRIC-COLLECTORS.md)
- **Memory promote.** An agent's memory can move up to the project, workspace or global tier; a promote into the global rule book waits for your approval.
- **Pins.** Save a message once per project, send it to Jarvis with one click from a tag on the orbit around the Jarvis circle. [Details](docs/USAGE.md#pins)
- **Voice input** (optional, off by default). Push-to-talk with a local Whisper model. [Details](docs/VOICE.md)
- **Telegram** (optional, off by default). Talk to Jarvis from your phone, a topic per workspace. [Details](docs/TELEGRAM.md)
- **Local only.** Listens on `127.0.0.1`, every event is on disk.

## Docs

- [docs/HARNESS.md](docs/HARNESS.md): agent turn and spend limits, verdict parsing and an optional gate.
- [docs/CONNECTIONS.md](docs/CONNECTIONS.md): connections, model catalog, squads, roles, logists and per-squad skills.
- [docs/RUNNERS.md](docs/RUNNERS.md): runner source contract, with a [skill](templates/runner-source/SKILL.md) and [examples](templates/runner-source/examples/README.md).
- [docs/METRIC-COLLECTORS.md](docs/METRIC-COLLECTORS.md): metric collector contract (numbers and verdicts with 24 h history), with a [skill](templates/metric-collector/SKILL.md) and an [example](templates/metric-collector/examples/README.md).
- [docs/FORMAT-CHANGES.md](docs/FORMAT-CHANGES.md): every breaking change of the pipeline spec, runner source and collector manifest formats, and how to migrate by hand.
- [docs/NOTES.md](docs/NOTES.md): notes folder and open items.
- [docs/PIPELINES.md](docs/PIPELINES.md): pipelines.
- [docs/TELEGRAM.md](docs/TELEGRAM.md): Telegram bridge.
- [docs/USAGE.md](docs/USAGE.md): everything the screen shows, safety, costs, and all settings (environment variables, defaults, data folder).
- [docs/VOICE.md](docs/VOICE.md): voice input setup and every voice setting.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): internals, HTTP API, tests (`npm run check`, `npm test`, `npm run e2e`), the token report script.

## License

[MIT](LICENSE)
