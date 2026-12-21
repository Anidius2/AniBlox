//! Windows of AniBlox and the tray icon. Windows are created only when needed: a click on
//! "Play" on the website opens just the small loading window, so AniBlox stays light.

use crate::launch::LaunchHub;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub fn focus(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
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

/// The main launcher window.
pub fn open_main(app: &AppHandle) {
    if app.get_webview_window("main").is_some() {
        return focus(app, "main");
    }
    let app = app.clone();
    // built off the main thread: from there (tray clicks, sync commands) Windows deadlocks
    std::thread::spawn(move || {
        let built = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .title("AniBlox")
            .inner_size(1100.0, 700.0)
            .min_inner_size(900.0, 600.0)
            .decorations(false)
            .center()
            .visible(true)
            .build();
        if let Err(e) = built {
            crate::util::log(format!("main window: {e}"));
        }
    });
}

/// The small loading window in the launcher's theme. `demo` shows a pretend launch (settings preview).
pub fn open_splash(app: &AppHandle, demo: bool) {
    if app.get_webview_window("splash").is_some() {
        return focus(app, "splash");
    }
    let page = if demo { "index.html#splash-demo" } else { "index.html#splash" };
    let app = app.clone();
    std::thread::spawn(move || {
        let built = WebviewWindowBuilder::new(&app, "splash", WebviewUrl::App(page.into()))
            .title("AniBlox")
            .inner_size(480.0, 300.0)
            .resizable(false)
            .maximizable(false)
            .decorations(false)
            .always_on_top(true)
            .focused(true)
            .center()
            .build();
        match built {
            Ok(w) => {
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
    let app = app.clone();
    std::thread::spawn(move || {
        let built = WebviewWindowBuilder::new(&app, "update", WebviewUrl::App("index.html#update".into()))
            .title("AniBlox")
            .inner_size(540.0, 440.0)
            .resizable(false)
            .maximizable(false)
            .decorations(false)
            .center()
            .build();
        if let Err(e) = built {
            crate::util::log(format!("update window: {e}"));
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
