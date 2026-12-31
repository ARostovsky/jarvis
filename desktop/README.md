# jarvis desktop shell

A Tauri v2 shell around the jarvis loopback server (http://127.0.0.1:7777).
No frontend build: the window loads the server's own `public/` UI over HTTP.

## What it does

- On launch it probes `GET /api/health`. A daemon already listening is attached
  as-is. If nothing answers it spawns `node <repo>/src/server/server.ts`
  (inherited env, cwd = repo root, output appended to
  `<data>/jarvis/server.log`), polls health every 500 ms for up to
  30 s, and only then opens the window.
- `<data>` is `$XDG_DATA_HOME` when set; without it, `$HOME/.local/share` on
  Linux, `$HOME/Library/Application Support` on macOS, `%LOCALAPPDATA%` on
  Windows.
- The tray menu has Show window, Hide window, a daemon status line
  (running spawned / running attached / stopped, refreshed every 2 s) and Quit.
- Quit kills the daemon only if this app spawned it. An attached daemon stays
  up. The window's X button hides the window instead of quitting.
- The daemon source resolves at spawn time: `JARVIS_REPO_DIR` overrides,
  else a packaged build uses the bundled payload (`resources/server`) with
  the bundled node (`resources/node`); a dev build without staged resources
  falls back to the checkout the app was built from (a compile-time path) and
  node from the PATH (on macOS also via the Homebrew taps, see the platform
  notes). A missing bundled payload or node in a packaged build opens the
  error page with a reinstall hint.
- The server port is fixed at 7777: the shell does not read `PORT`, unlike
  `bin/jarvis.mjs`.
- A `jarvis restart` (soft restart) replaces the server process behind the
  same port. The replacement daemon is not this app's child: quitting the
  shell leaves it running and the status line switches to attached.
- A second launch focuses the first shell's window instead of starting again
  (tauri-plugin-single-instance).
- If the daemon does not come up (spawn failure or 30 s timeout), the window
  opens on a small error page pointing at the server log.

## Install and run

Download the bundle for your OS from the GitHub releases: `.deb` and
AppImage on Linux, `.msi` and NSIS setup `.exe` on Windows, `.dmg` on macOS
(arm64). Install it and launch the app: it starts its own daemon from the
bundled resources and opens the window. Nothing else is needed: no jarvis
checkout, no system node, no install.sh.

The installers are large because they carry the whole server payload plus a
Node runtime: on linux the staged payload is about 380 MB unpacked (mostly
the Agent SDK) and the node dist about 210 MB. Expect installers around
250 MB (AppImage), 150 MB (Windows setup) and 160 MB (dmg); approximate,
the release build tells the exact sizes.

A daemon already listening on 127.0.0.1:7777 is attached as-is, without
touching the bundled resources.

The installers are unsigned. macOS Gatekeeper blocks a first launch of the
app: right-click it in Applications and choose Open once, then confirm.
Windows SmartScreen shows a warning for the setup: choose More info, then
Run anyway. Linux bundles are unsigned, so package-manager prompts may
warn.

Agent features that spawn sessions in git worktrees need git on the PATH of
the target machine; the core server and UI do not.

`JARVIS_REPO_DIR` overrides the daemon source; mainly a dev escape hatch.

## Performance

Linux only; this is WebKitGTK guidance, the other platforms use their own
web views. Animations run through WebKitGTK, whose DMA-BUF renderer is slow
and glitchy on the NVIDIA proprietary driver. The app therefore sets
`WEBKIT_DISABLE_DMABUF_RENDERER=1` on itself before WebKit initializes
(`src/main.rs`); a value from the launch environment overrides that default.
If animations still feel slower than in Chrome, try also
`WEBKIT_FORCE_COMPOSITING_MODE=1` from the launch environment before
changing anything in the web UI. Most jarvis animations are already
compositor-friendly (opacity and transform); the known hot spots that are not
are stroke-dashoffset (public/css/graph.css:31), stroke-width
(public/css/graph.css:267), box-shadow keyframes
(public/css/pipeline.css:233), and the grid-template-rows transition
(public/css/columns.css:264).

## Platform notes

Linux is the daily driver. The WebKitGTK variables from the Performance
section apply: the app sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` on itself
unless the launch environment overrides it, and
`WEBKIT_FORCE_COMPOSITING_MODE=1` stays a user-side option.

macOS renders through WKWebView, so the `WEBKIT_*` variables do not apply.
Node is resolved from the bundled runtime first, then the PATH, then probed
at `/opt/homebrew/bin/node` and `/usr/local/bin/node` (Homebrew's taps).
Quitting stops a spawned daemon through the Unix path:
SIGTERM, then kill. Not tested on real hardware yet; GitHub CI covers macOS
once it runs.

Windows resolves node from the bundled `node.exe` first, then by scanning
the PATH for `node.exe`.
Logging never trusts stderr: a packaged GUI app gets a null stderr, where a
plain `eprintln!` would panic, so failed log writes are dropped and the error
page carries the reason instead. Quitting is not graceful: the server has no
Windows signal handlers, so the
shell kills the daemon it spawned directly (TerminateProcess), and agent
sessions or runners the daemon owns may not stop cleanly. There is no SIGTERM
equivalent. The server log lives under `%LOCALAPPDATA%/jarvis/`.

## Prerequisites

- `cargo install tauri-cli --version "^2"` once.
- Linux: Rust (rustup), Node >= 24 on the PATH, and
  `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`,
  `libayatana-appindicator3-dev` (tray), `libssl-dev`, `build-essential`.
- macOS: Rust (rustup), Node >= 24 on the PATH, Xcode command line tools.
- Windows: Rust (MSVC toolchain), Node >= 24 on the PATH; WebView2 ships
  with Windows 10+.

These are for `cargo tauri dev` and building from source. A packaged
install has no prerequisites beyond the OS.

## Commands

```sh
cargo tauri dev          # run the shell unpackaged
cargo tauri build        # build binary + bundles into target/release/bundle/
```

Bundles per OS: `.deb` + `.AppImage` on Linux, `.msi` + NSIS setup `.exe` on
Windows, `.dmg` on macOS.

To exercise the bundled layout locally before a real bundle, stage
`desktop/resources/server` (a repo export plus `npm ci --omit=dev`) and
`desktop/resources/node` (extract a node 24 dist, strip its top dir).
The tauri build script copies the staged `desktop/resources` into
`target/<debug|release>/` at build time, and a `cargo tauri dev` run
resolves resources from there; deleting `desktop/resources` after a build
leaves the stale target copy in place until the next build.
The staged contents of `desktop/resources` are gitignored; only a small
`README.md` placeholder stays tracked so the build works from a fresh
checkout without staging.

The desktop version stays numeric (msi cannot bundle prerelease identifiers); package.json may carry the prerelease suffix.

The icon source of truth is `../public/favicon.svg` (the web favicon).
`cargo install resvg --locked` once, then after changing the SVG:

```sh
resvg -w 1024 -h 1024 ../public/favicon.svg icon-src.png   # big raster for the bundle set
resvg -w 24 -h 24 icons/tray.svg icons/tray.png            # tray icon: cyan-only favicon variant,
cargo tauri icon icon-src.png                              #   dark strokes vanish on the dark GNOME bar
```
