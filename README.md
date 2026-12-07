[![CI](https://github.com/ARostovsky/jarvis/actions/workflows/ci.yml/badge.svg)](https://github.com/ARostovsky/jarvis/actions/workflows/ci.yml)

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

The installer checks the release checksum, puts the app in `~/.local/lib/jarvis/<version>/` (set `JARVIS_PREFIX` to change it), and links `~/.local/bin/jarvis`; make sure that folder is in your `PATH`. Run it again to install a newer release, then `jarvis restart`; the installer keeps the previous version for rollback (`<prefix>/current` points at the active one, `<prefix>/previous` at the one before) and removes older ones, since each has its own `node_modules`. While the server is running it removes nothing and tells you to `jarvis restart` and run it again. The prefix may not be your home folder or the Jarvis data or config folder, or inside or above them. `JARVIS_VERSION=1.2.3` pins a version and `| sh -s -- --dry-run` prints the steps and writes nothing. Read the [script](install.sh) first if you like.

**From source** instead:

```bash
git clone https://github.com/ARostovsky/jarvis.git
cd jarvis
npm install
ln -s "$PWD/bin/jarvis.mjs" ~/.local/bin/jarvis   # once; any folder in your PATH works

jarvis
```

**Uninstall.** Follow the link to find the app folder, then remove both: `readlink ~/.local/bin/jarvis` prints `<prefix>/current/bin/jarvis.mjs`; run `jarvis stop`, then `rm ~/.local/bin/jarvis` and `rm -r <prefix>`. Your data stays: events and logs in `~/.local/share/jarvis/`, settings in `~/.config/jarvis/`. Delete those too only if you want a clean slate.

Also `jarvis stop|restart|status|logs`; foreground: `npm start`. Then click **NEW WORKSPACE**, name it, optionally give the path to your git project, and describe a goal in the Jarvis chat.

![Jarvis in the center, agents around it, Jarvis's chat on the right](docs/screenshots/hero.png)

## Features

- **Live map** of Jarvis and its agents, one tab per workspace.
- **Safe by default.** Every agent works in its own git worktree; you review and merge; nothing is lost silently.
- **Approvals, costs, teams.** ALLOW / DENY cards only when needed; cost per agent and workspace; leads hire helpers.
- **Notes folder, open items, pipelines, jobs panel.** Shared markdown notes, specs-driven pipelines, long jobs polled without tokens.
- **Connections.** Your Anthropic login or a company gateway such as LiteLLM, per workspace.
- **Voice input** (optional, off by default). Push-to-talk with a local Whisper model. [Details](docs/VOICE.md)
- **Telegram** (optional, off by default). Talk to Jarvis from your phone, a topic per workspace. [Details](docs/TELEGRAM.md)
- **Local only.** Listens on `127.0.0.1`, every event is on disk.

## Docs

- [docs/HARNESS.md](docs/HARNESS.md): agent turn and spend limits, verdict parsing and an optional gate.
- [docs/JOB-SOURCES.md](docs/JOB-SOURCES.md): job source contract, with a [skill](templates/job-source/SKILL.md) and [examples](templates/job-source/examples/README.md).
- [docs/NOTES.md](docs/NOTES.md): notes folder and open items.
- [docs/PIPELINES.md](docs/PIPELINES.md): pipelines.
- [docs/TELEGRAM.md](docs/TELEGRAM.md): Telegram bridge.
- [docs/USAGE.md](docs/USAGE.md): everything the screen shows, safety, costs, and all settings (environment variables, defaults, data folder).
- [docs/VOICE.md](docs/VOICE.md): voice input setup and every voice setting.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): internals, HTTP API, tests (`npm run check`, `npm test`, `npm run e2e`), the token report script.

## License

[MIT](LICENSE)
