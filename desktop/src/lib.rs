// Tauri v2 shell for the jarvis loopback server. The window attaches to an
// already-running daemon at http://127.0.0.1:7777, or spawns one from the
// repo checkout and kills it again on quit, but only that spawned child.

use std::{
    fs::OpenOptions,
    io::{Read as _, Write as _},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

const HOST: &str = "127.0.0.1";
const PORT: u16 = 7777;
const URL: &str = "http://127.0.0.1:7777";

pub struct DaemonState {
    child: Mutex<Option<Child>>,
    status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

// The daemon root, as a free function so the order is testable without an
// AppHandle: JARVIS_REPO_DIR wins unconditionally, else the bundled payload
// (only when its entry file is there), else the checkout the app was built
// from for dev runs (the manifest dir is desktop/, its parent the repo root).
fn server_root(
    env_dir: Option<std::ffi::OsString>,
    bundled: Option<PathBuf>,
    manifest_parent: Option<PathBuf>,
) -> Option<PathBuf> {
    // An empty value means "not really set" (e.g. JARVIS_REPO_DIR= in a shell).
    if let Some(dir) = env_dir.filter(|dir| !dir.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    if let Some(root) = bundled {
        if root.join("src/server/server.ts").is_file() {
            return Some(root);
        }
    }
    manifest_parent
}

// The repo checkout this app was built from, for dev runs. Only real when
// that dir exists: on an end-user machine the compile-time path is a dead
// CI path, and trusting it would make the missing-payload error unreachable.
fn manifest_parent() -> Option<PathBuf> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().map(|dir| dir.to_path_buf())?;
    dir.is_dir().then_some(dir)
}

fn health_ok() -> bool {
    let addr = match (HOST, PORT).to_socket_addrs() {
        Ok(mut addrs) => match addrs.next() {
            Some(addr) => addr,
            None => return false,
        },
        Err(_) => return false,
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_secs(2)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = format!("GET /api/health HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 256];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    // Judge only the HTTP status line, not whatever follows in the response.
    let head = &buf[..n];
    let line = &head[..head.iter().position(|&b| b == b'\n').unwrap_or(n)];
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    let Some((version, rest)) = line.split_once(u8::is_ascii_whitespace) else {
        return false;
    };
    let code = rest.split_once(u8::is_ascii_whitespace).map_or(rest, |(code, _)| code);
    (version == b"HTTP/1.0" || version == b"HTTP/1.1") && code == b"200"
}

// The bundled node runtime ships under the tauri resources dir; the Windows
// node zip extracts flat, hence the different shape per OS.
fn bundled_node(resource_dir: Option<&Path>) -> Option<PathBuf> {
    #[cfg(windows)]
    const REL: &str = "resources/node/node.exe";
    #[cfg(not(windows))]
    const REL: &str = "resources/node/bin/node";
    let node = resource_dir?.join(REL);
    node.is_file().then_some(node)
}

// A GUI app may see a minimal PATH: a Finder-launched macOS app misses
// Homebrew, a packaged Windows app sees a bare environment. Resolve node to
// a full path on those two; Linux keeps the plain PATH lookup. The bundled
// runtime wins when present; Err means nothing concrete was found, so the
// caller can say so instead of spawning a doomed bare "node".
#[cfg(any(windows, target_os = "macos"))]
fn node_command(resource_dir: Option<&Path>) -> Result<Command, ()> {
    if let Some(node) = bundled_node(resource_dir) {
        return Ok(Command::new(node));
    }
    #[cfg(windows)]
    const NODE: &str = "node.exe";
    #[cfg(not(windows))]
    const NODE: &str = "node";
    let resolved = std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .find(|dir| dir.join(NODE).is_file())
            .map(|dir| dir.join(NODE))
    });
    // The usual Homebrew taps, absent from the PATH a Finder launch gets.
    #[cfg(target_os = "macos")]
    let resolved = resolved.or_else(|| {
        ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
            .into_iter()
            .map(PathBuf::from)
            .find(|node| node.is_file())
    });
    resolved.map(Command::new).ok_or(())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn node_command(resource_dir: Option<&Path>) -> Result<Command, ()> {
    // Bare "node" stays the fallback exactly like before: a dev run just
    // uses whatever node is on the PATH.
    Ok(Command::new(bundled_node(resource_dir).unwrap_or_else(|| PathBuf::from("node"))))
}

// eprintln! panics on the null stderr of a Windows GUI app; the error window
// already surfaces the reason, so just ignore a failed write.
fn log(msg: &str) {
    let _ = writeln!(std::io::stderr(), "{msg}");
}

// node src/server/server.ts, cwd = repo root, inherited env (minus the
// listen-fd handoff vars: a leaked fd 3 would make the daemon adopt a dead
// socket), stdout+stderr appended to <data dir>/jarvis/server.log. Without
// XDG_DATA_HOME the per-OS default applies. Err is the error-window reason.
// In dev builds the resource dir resolves to target/<debug|release>/, where
// the tauri build script copies the staged desktop/resources at build time;
// deleting desktop/resources after a build leaves the stale target copy in
// place until the next build.
fn spawn_daemon(app: &AppHandle) -> Result<Child, String> {
    let resource_dir = app.path().resource_dir().ok();
    let root = server_root(
        std::env::var_os("JARVIS_REPO_DIR"),
        resource_dir.as_deref().map(|dir| dir.join("resources/server")),
        manifest_parent(),
    )
    .ok_or_else(|| {
        "The jarvis server payload is missing from this app's resources. Reinstall the app, or set JARVIS_REPO_DIR to a jarvis checkout.".to_string()
    })?;
    let data = match std::env::var_os("XDG_DATA_HOME") {
        Some(dir) => PathBuf::from(dir),
        None => {
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                PathBuf::from(std::env::var_os("HOME").ok_or("Cannot locate the data dir for the log.")?).join(".local/share")
            }
            #[cfg(target_os = "macos")]
            {
                PathBuf::from(std::env::var_os("HOME").ok_or("Cannot locate the data dir for the log.")?).join("Library/Application Support")
            }
            #[cfg(windows)]
            {
                PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Cannot locate the data dir for the log.")?)
            }
        }
    };
    let log_path = data.join("jarvis/server.log");
    let parent = log_path.parent().ok_or("Cannot locate the data dir for the log.")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("Cannot create the log dir: {e}"))?;
    let out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("Cannot open the jarvis server log: {e}"))?;

    let mut command = node_command(resource_dir.as_deref())
        .map_err(|()| "Cannot find node: neither the bundled node runtime nor node on the PATH this app sees. Reinstall the app.".to_string())?;

    command
        .arg(root.join("src/server/server.ts"))
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::from(out.try_clone().map_err(|e| format!("Cannot reopen the jarvis server log: {e}"))?))
        .stderr(Stdio::from(out))
        .env_remove("JARVIS_LISTEN_FD")
        .env_remove("JARVIS_RESTART_PARENT_PID")
        .spawn()
        .map_err(|e| {
            log(&format!("jarvis-desktop: cannot spawn the daemon: {e}"));
            "Cannot spawn the daemon. See the jarvis server log.".to_string()
        })
}

fn build_window(app: &AppHandle, url: &str) {
    let build = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse().unwrap()))
        .title("jarvis")
        .inner_size(1400.0, 900.0)
        .build();
    match build {
        Ok(window) => {
            let hidden = window.clone();
            window.on_window_event(move |event| {
                // The X button hides into the tray instead of killing the app
                // (and with it a daemon this app spawned).
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = hidden.hide();
                }
            });
        }
        Err(e) => log(&format!("jarvis-desktop: cannot open the window: {e}")),
    }
}

fn open_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    build_window(app, URL);
}

// The reason can carry markup-breaking characters (io::Error strings quote
// paths), so it must never enter the HTML raw.
fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

// A data: URL body must be URL-encoded as a whole: raw '#', '"', '<', '&'
// would end or corrupt it even after HTML escaping.
fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for byte in s.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'~' | b'-') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

// data: URL error page: no bundled assets, no console in a packaged app.
fn open_error_window(app: &AppHandle, reason: &str) {
    log(&format!("jarvis-desktop: {reason}"));
    if app.get_webview_window("main").is_some() {
        return;
    }
    let html = format!(
        "<!doctype html><html><head><title>jarvis</title></head><body><h1>jarvis desktop shell</h1><p>The jarvis daemon failed to start.</p><p>{}</p><p>See the jarvis server log, then use the tray menu Quit, fix and relaunch.</p></body></html>",
        escape_html(reason)
    );
    let data_url = format!("data:text/html,{}", percent_encode(&html));
    build_window(app, &data_url);
}

// Unix: the daemon traps SIGTERM to stop runners and agent sessions
// (server.ts), so ask politely first, escalate to SIGKILL only after 10 s.
// Windows has no SIGTERM equivalent and the server has no Windows signal
// handlers, so there the kill below is all there is.
fn stop_spawned_daemon(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return; // already exited, nothing to signal
    }
    #[cfg(unix)]
    {
        let _ = unsafe { libc::kill(child.id() as i32, libc::SIGTERM) };
        for _ in 0..100 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn daemon_running_spawned(state: &DaemonState) -> bool {
    let mut guard = state.child.lock().unwrap();
    match guard.as_mut() {
        // try_wait also reaps an exited child, so the status stops claiming spawned.
        Some(child) => !matches!(child.try_wait(), Ok(Some(_))),
        None => false,
    }
}

fn update_status(app: &AppHandle) {
    let state = app.state::<DaemonState>();
    let text = if daemon_running_spawned(&state) {
        "daemon: running (spawned)"
    } else if health_ok() {
        "daemon: running (attached)"
    } else {
        "daemon: stopped"
    };
    let item = state.status_item.lock().unwrap();
    if let Some(item) = item.as_ref() {
        let _ = item.set_text(text);
    }
}

fn start_daemon(app: AppHandle) {
    if health_ok() {
        open_window(&app);
        return;
    }
    let child = match spawn_daemon(&app) {
        Ok(child) => child,
        Err(reason) => {
            open_error_window(&app, &reason);
            return;
        }
    };
    // Own the child before the wait loop: quitting mid-boot must still stop it.
    *app.state::<DaemonState>().child.lock().unwrap() = Some(child);
    let mut healthy = false;
    for _ in 0..60 {
        if health_ok() {
            healthy = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    if healthy {
        open_window(&app);
    } else {
        open_error_window(&app, "Daemon not healthy after 30 s. See the jarvis server log.");
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Second launch: focus the existing shell, never spawn a second daemon.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(DaemonState {
            child: Mutex::new(None),
            status_item: Mutex::new(None),
        })
        .setup(|app| {
            let show = MenuItem::with_id(app, "show", "Show window", true, None::<&str>)?;
            let hide = MenuItem::with_id(app, "hide", "Hide window", true, None::<&str>)?;
            let status = MenuItem::with_id(app, "status", "daemon: checking...", false, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &hide, &status, &quit])?;
            *app.state::<DaemonState>().status_item.lock().unwrap() = Some(status);

            let mut tray = TrayIconBuilder::with_id("tray")
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => open_window(app),
                    "hide" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            // Dedicated 24 px render of the favicon: the 1024-bundle icon
            // downscaled to tray size smears the thin rings.
            if let Ok(image) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png")) {
                tray = tray.icon(image);
            }
            tray.build(app)?;

            let startup = app.handle().clone();
            std::thread::spawn(move || start_daemon(startup));
            let poller = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(2));
                update_status(&poller);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the jarvis desktop shell")
        .run(|app, event| {
            // Stop only the daemon this app spawned; an attached one keeps running.
            if let RunEvent::Exit = event {
                let state = app.state::<DaemonState>();
                let mut guard = state.child.lock().unwrap();
                if let Some(mut child) = guard.take() {
                    drop(guard);
                    stop_spawned_daemon(&mut child);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    // Unique dir per test: the test threads share the temp root.
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("jarvis-desktop-test/{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"").unwrap();
    }

    #[test]
    fn env_dir_wins_unconditionally() {
        let bundled = temp_dir("env/bundled");
        touch(&bundled.join("src/server/server.ts"));
        let root = server_root(
            Some(PathBuf::from("/from-env").into_os_string()),
            Some(bundled),
            Some(PathBuf::from("/checkout")),
        )
        .unwrap();
        assert_eq!(root, PathBuf::from("/from-env"));
    }

    #[test]
    fn bundled_preferred_over_manifest_parent() {
        let bundled = temp_dir("bundled/bundled");
        touch(&bundled.join("src/server/server.ts"));
        let root =
            server_root(None, Some(bundled.clone()), Some(PathBuf::from("/checkout"))).unwrap();
        assert_eq!(root, bundled);
    }

    #[test]
    fn manifest_parent_when_bundled_missing() {
        let root = server_root(None, None, Some(PathBuf::from("/checkout"))).unwrap();
        assert_eq!(root, PathBuf::from("/checkout"));
        // A bundled root without the entry file is as good as absent.
        let bundled = temp_dir("fallback/bundled");
        let root = server_root(None, Some(bundled), Some(PathBuf::from("/checkout"))).unwrap();
        assert_eq!(root, PathBuf::from("/checkout"));
    }

    #[test]
    fn env_dir_empty_falls_through_to_bundled() {
        let bundled = temp_dir("env-empty/bundled");
        touch(&bundled.join("src/server/server.ts"));
        let root = server_root(
            Some(std::ffi::OsString::new()),
            Some(bundled.clone()),
            Some(PathBuf::from("/checkout")),
        )
        .unwrap();
        assert_eq!(root, bundled);
    }

    #[test]
    fn bundled_when_manifest_parent_none() {
        let bundled = temp_dir("no-manifest/bundled");
        touch(&bundled.join("src/server/server.ts"));
        let root = server_root(None, Some(bundled.clone()), None).unwrap();
        assert_eq!(root, bundled);
    }

    #[test]
    fn none_when_no_root_anywhere() {
        assert!(server_root(None, None, None).is_none());
    }

    #[test]
    fn error_window_reason_escaped_and_encoded() {
        let html = format!("<p>{}</p>", escape_html("no such file: \"a & b <c>\" #1"));
        assert_eq!(html, "<p>no such file: &quot;a &amp; b &lt;c&gt;&quot; #1</p>");
        let encoded = percent_encode(&html);
        assert!(!encoded.bytes().any(|b| matches!(b, b' ' | b'"' | b'<' | b'>' | b'&' | b'#')));
        assert!(encoded.contains("%3Cp%3Eno%20such%20file"));
    }

    #[test]
    fn bundled_node_candidate_shape() {
        #[cfg(windows)]
        let rel = "resources/node/node.exe";
        #[cfg(not(windows))]
        let rel = "resources/node/bin/node";
        assert!(bundled_node(None).is_none());
        let dir = temp_dir("node/empty");
        assert!(bundled_node(Some(&dir)).is_none());
        touch(&dir.join(rel));
        assert_eq!(bundled_node(Some(&dir)), Some(dir.join(rel)));
    }
}
