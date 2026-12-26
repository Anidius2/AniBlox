//! Windows of AniBlox and the tray icon. Windows are created only when needed: a click on
//! "Play" on the website opens just the small loading window, so AniBlox stays light.

use crate::launch::LaunchHub;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub fn focus(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        rest(&w, false);
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub fn close(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.destroy();
    }
}

/// A launcher nobody sees (hidden for a game, minimized) stops drawing and asks WebView2 to
/// give its memory back, so Roblox gets it; `false` brings it back as it was.
pub fn rest(w: &tauri::WebviewWindow, on: bool) {
    #[cfg(windows)]
    let _ = w.with_webview(move |v| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows_core::Interface;
        let c = v.controller();
        let _ = c.SetIsVisible(!on);
        if let Ok(core) = c.CoreWebView2() {
            // older WebView2 runtimes don't have this: they only stop drawing
            if let Ok(core) = core.cast::<ICoreWebView2_19>() {
                let level = if on { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
                let _ = core.SetMemoryUsageTargetLevel(level);
            }
        }
    });
    #[cfg(not(windows))]
    let _ = (w, on);
}

/// How much bigger than a 1080p screen this monitor is (1 … 2): the launcher grows with the
/// screen, so it looks the same on 1080p, 1440p and 4K whatever Windows' own scaling is.
fn screen_scale(m: &tauri::Monitor) -> f64 {
    let sf = m.scale_factor().max(0.5);
    let area = m.work_area();
    let (w, h) = (area.size.width as f64 / sf, area.size.height as f64 / sf);
    (w / 1920.0).min(h / 1040.0).clamp(1.0, 2.0)
}

/// The screen scale of the main monitor, for the small fixed-size windows (loading, update, pop-ups).
pub fn grow(app: &AppHandle) -> f64 {
    app.primary_monitor().ok().flatten().map(|m| screen_scale(&m)).unwrap_or(1.0)
}

static ZOOM: std::sync::Mutex<f64> = std::sync::Mutex::new(1.0);

/// Scales the launcher's page to its screen, and down a little in a window smaller than
/// the layout is made for (a 720p screen, a window squeezed by hand), so nothing breaks.
pub fn fit(w: &tauri::WebviewWindow) {
    if w.is_minimized().unwrap_or(false) {
        return;
    }
    let (Ok(size), Ok(sf)) = (w.inner_size(), w.scale_factor()) else { return };
    if size.width == 0 || size.height == 0 {
        return;
    }
    let mut z = w.current_monitor().ok().flatten().map(|m| screen_scale(&m)).unwrap_or(1.0);
    let (lw, lh) = (size.width as f64 / sf / z, size.height as f64 / sf / z);
    if lw < 900.0 || lh < 600.0 {
        z *= (lw / 900.0).min(lh / 600.0).max(0.75);
    }
    // steps of 2.5 %: no relayout on every pixel while the window is dragged
    let z = (z * 40.0).round() / 40.0;
    if let Ok(mut last) = ZOOM.lock() {
        if (*last - z).abs() < 0.001 {
            return;
        }
        *last = z;
    }
    let _ = w.set_zoom(z);
}

/// The window's own colour before the page is drawn: the theme's background, not a white flash.
fn bg_file() -> std::path::PathBuf {
    crate::util::data_dir().join("window-bg.txt")
}

pub fn background() -> tauri::window::Color {
    let hex = std::fs::read_to_string(bg_file()).unwrap_or_default();
    let hex = hex.trim().trim_start_matches('#');
    let part = |i: usize| hex.get(i..i + 2).and_then(|p| u8::from_str_radix(p, 16).ok());
    match (hex.len(), part(0), part(2), part(4)) {
        (6, Some(r), Some(g), Some(b)) => tauri::window::Color(r, g, b, 255),
        _ => tauri::window::Color(10, 10, 11, 255),
    }
}

/// The page tells which background its theme has, for the next window that opens.
#[tauri::command]
pub fn window_bg(hex: String) {
    let hex = hex.trim().to_lowercase();
    if hex.len() == 7 && hex.starts_with('#') && hex[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        if std::fs::read_to_string(bg_file()).map(|o| o.trim() != hex).unwrap_or(true) {
            let _ = std::fs::write(bg_file(), &hex);
        }
    }
}

/// The main launcher window.
/// A window being made right now. The check "is it open?" and the making are apart (the making
/// runs on its own thread), so two quick calls both saw "not open" and made two windows.
pub(crate) struct Building(&'static str);

static BUILDING: std::sync::Mutex<Vec<&'static str>> = std::sync::Mutex::new(Vec::new());

impl Building {
    pub(crate) fn claim(label: &'static str) -> Option<Self> {
        let mut b = BUILDING.lock().unwrap_or_else(|e| e.into_inner());
        if b.contains(&label) {
            return None;
        }
        b.push(label);
        Some(Self(label))
    }
}

impl Drop for Building {
    fn drop(&mut self) {
        BUILDING.lock().unwrap_or_else(|e| e.into_inner()).retain(|l| *l != self.0);
    }
}

pub fn open_main(app: &AppHandle) {
    if app.get_webview_window("main").is_some() {
        return focus(app, "main");
    }
    // already being made (a shortcut clicked many times): the window comes once
    let Some(guard) = Building::claim("main") else { return };
    let app = app.clone();
    // built off the main thread: from there (tray clicks, sync commands) Windows deadlocks
    std::thread::spawn(move || {
        let _guard = guard;
        // the opening size grows with the screen and never runs past it (a 720p laptop)
        let (mut w, mut h) = (1100.0, 700.0);
        if let Ok(Some(m)) = app.primary_monitor() {
            let s = screen_scale(&m);
            let sf = m.scale_factor().max(0.5);
            let area = m.work_area();
            let (aw, ah) = (area.size.width as f64 / sf, area.size.height as f64 / sf);
            w = (1100.0 * s).min(aw * 0.94);
            h = (700.0 * s).min(ah * 0.92);
        }
        if let Ok(mut z) = ZOOM.lock() {
            *z = 1.0; // a new page starts unscaled
        }
        let built = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .title("AniBlox")
            .inner_size(w, h)
            .min_inner_size(760.0, 500.0)
            .decorations(false)
            .background_color(background())
            .center()
            .visible(true)
            .build();
        match built {
            Ok(win) => fit(&win),
            Err(e) => crate::util::log(format!("main window: {e}")),
        }
    });
}

/// The small loading window in the launcher's theme. `demo` shows a pretend launch (settings preview).
pub fn open_splash(app: &AppHandle, demo: bool) {
    if app.get_webview_window("splash").is_some() {
        return focus(app, "splash");
    }
    let Some(guard) = Building::claim("splash") else { return };
    let page = if demo { "index.html#splash-demo" } else { "index.html#splash" };
    let app = app.clone();
    std::thread::spawn(move || {
        let _guard = guard;
        let g = grow(&app);
        let built = WebviewWindowBuilder::new(&app, "splash", WebviewUrl::App(page.into()))
            .title("AniBlox")
            .background_color(background())
            .inner_size(480.0 * g, 300.0 * g)
            .resizable(false)
            .maximizable(false)
            .decorations(false)
            .always_on_top(true)
            .focused(true)
            .center()
            .build();
        match built {
            Ok(w) => {
                let _ = w.set_zoom(g);
                let _ = w.set_focus();
            }
            Err(e) => crate::util::log(format!("splash window: {e}")),
        }
    });
}

/// The update window: what's new, then a download with progress.
pub fn open_update(app: &AppHandle) {
    if app.get_webview_window("update").is_some() {
        return focus(app, "update");
    }
    let Some(guard) = Building::claim("update") else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let _guard = guard;
        let g = grow(&app);
        let built = WebviewWindowBuilder::new(&app, "update", WebviewUrl::App("index.html#update".into()))
            .title("AniBlox")
            .background_color(background())
            .inner_size(540.0 * g, 440.0 * g)
            .resizable(false)
            .maximizable(false)
            .decorations(false)
            .center()
            .build();
        match built {
            Ok(w) => {
                let _ = w.set_zoom(g);
            }
            Err(e) => crate::util::log(format!("update window: {e}")),
        }
    });
}

#[tauri::command]
pub async fn open_update_window(app: AppHandle) {
    open_update(&app);
}

/// Quits when there is nothing left to do: no windows, no launch, no Roblox to watch,
/// and the player didn't ask to keep AniBlox in the tray.
pub fn exit_if_idle(app: &AppHandle) {
    // the hidden tray menu doesn't count
    if app.webview_windows().keys().any(|l| l != "tray") || stay_in_tray(app) {
        return;
    }
    let hub = app.state::<LaunchHub>();
    if !hub.keep_alive() {
        app.exit(0);
    }
}

/// AniBlox keeps running in the tray after its window is closed.
/// (friend pop-ups also need AniBlox running in the background)
pub fn stay_in_tray(app: &AppHandle) -> bool {
    let s = app.state::<crate::settings::SettingsStore>().get();
    s.close_to_tray || s.notify.friends
}

// window-creating commands are async: synchronous ones deadlock on Windows
#[tauri::command]
pub async fn splash_demo(app: AppHandle) {
    open_splash(&app, true);
}

#[tauri::command]
pub async fn open_launcher(app: AppHandle) {
    open_main(&app);
}
