#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // WebKitGTK's DMA-BUF renderer is slow and glitchy on the NVIDIA
    // proprietary driver, the documented workaround. Must sit in the env
    // before WebKit initializes; a value set by the launch environment wins.
    // Linux only: macOS uses WKWebView, where this env var is meaningless.
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
    jarvis_desktop_lib::run();
}
