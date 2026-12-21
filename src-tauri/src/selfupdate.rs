//! The update window. AniBlox downloads the new installer, copies itself to Temp and starts the
//! copy with `--update-run <installer> <AniBlox.exe> <version>`, then quits so its files can be
//! replaced. The copy shows a small window in the launcher's style while the installer runs
//! silently, then starts the new AniBlox — no grey setup wizard.

use crate::uninstall::{hidden, running};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const MAIN_EXE: &str = "AniBlox.exe";

struct Job {
    setup: PathBuf,
    target: PathBuf,
    version: String,
}

fn web_dir() -> PathBuf {
    std::env::temp_dir().join("AniBlox Update WebView")
}

/// Hands the downloaded installer to a copy of AniBlox in Temp. false = the copy couldn't start.
pub fn start(setup: &Path, version: &str) -> bool {
    let Ok(me) = std::env::current_exe() else { return false };
    let copy = std::env::temp_dir().join(format!("AniBlox-updater-{}.exe", std::process::id()));
    std::fs::copy(&me, &copy).is_ok()
        && Command::new(&copy).arg("--update-run").arg(setup).arg(&me).arg(version).current_dir(std::env::temp_dir()).spawn().is_ok()
}

pub fn run_window(setup: PathBuf, target: PathBuf, version: String, context: tauri::Context<tauri::Wry>) {
    let app = tauri::Builder::default()
        .manage(Job { setup, target, version })
        .invoke_handler(tauri::generate_handler![up_info, up_run, up_launch, up_site, up_window])
        .setup(|app| {
            WebviewWindowBuilder::new(app, "update-run", WebviewUrl::App("update/index.html".into()))
                .title("AniBlox")
                .inner_size(400.0, 460.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .shadow(true)
                .center()
                .always_on_top(true)
                .visible(false)
                .background_color(tauri::window::Color(5, 5, 5, 255))
                .data_directory(web_dir())
                .build()?;
            Ok(())
        })
        .build(context);
    let Ok(app) = app else { return };
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            let setup = app.state::<Job>().setup.clone();
            remove_later(&setup);
        }
    });
}

/// The copy in Temp, the installer and the web data go away a couple of seconds after the window closes.
fn remove_later(setup: &Path) {
    let Ok(me) = std::env::current_exe() else { return };
    if !me.starts_with(std::env::temp_dir()) {
        return;
    }
    let script = format!(
        "/C ping 127.0.0.1 -n 3 >nul & del /f /q \"{}\" & del /f /q \"{}\" & rmdir /s /q \"{}\"",
        me.display(),
        setup.display(),
        web_dir().display()
    );
    let mut cmd = Command::new("cmd");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.raw_arg(script);
    }
    #[cfg(not(windows))]
    cmd.arg(script);
    let _ = hidden(&mut cmd).current_dir(std::env::temp_dir()).spawn();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    from: String,
    to: String,
}

#[tauri::command]
fn up_info(job: tauri::State<'_, Job>) -> Info {
    Info { from: env!("CARGO_PKG_VERSION").into(), to: job.version.clone() }
}

/// What the AniBlox installer recorded: the installed version.
#[cfg(windows)]
fn installed_version() -> Option<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    let key = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\AniBlox").ok()?;
    key.get_value("DisplayVersion").ok()
}
#[cfg(not(windows))]
fn installed_version() -> Option<String> {
    None
}

fn install(job: &Job) -> Result<(), String> {
    if !job.setup.exists() {
        return Err("missing".into());
    }
    // the old AniBlox quits by itself; give it a moment, then make sure (the tray copy too)
    for _ in 0..25 {
        if !running(MAIN_EXE) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    if running(MAIN_EXE) {
        let _ = hidden(Command::new("taskkill").args(["/F", "/IM", MAIN_EXE])).status();
        std::thread::sleep(std::time::Duration::from_millis(700));
    }
    // silent: no wizard; /UPDATE keeps the player's shortcuts as they are
    let status = Command::new(&job.setup).args(["/S", "/UPDATE"]).status().map_err(|_| "run")?;
    if !status.success() {
        return Err(format!("exit:{}", status.code().unwrap_or(-1)));
    }
    if !job.version.is_empty() && installed_version().is_some_and(|v| v != job.version) {
        return Err("verify".into());
    }
    Ok(())
}

#[tauri::command]
async fn up_run(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || install(&app.state::<Job>())).await.map_err(|_| "run".to_string())?
}

/// Starts the new AniBlox and closes this window.
#[tauri::command]
fn up_launch(app: tauri::AppHandle, job: tauri::State<'_, Job>) -> Result<(), String> {
    let mut cmd = Command::new(&job.target);
    if let Some(dir) = job.target.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn().map_err(|_| "not-found")?;
    app.exit(0);
    Ok(())
}

/// The update failed: the site has the installer.
#[tauri::command]
fn up_site() {
    let _ = Command::new("explorer").arg("https://aniblox.pages.dev").spawn();
}

#[tauri::command]
fn up_window(app: tauri::AppHandle, action: String) {
    let Some(w) = app.get_webview_window("update-run") else { return };
    let _ = match action.as_str() {
        "show" => w.show().and_then(|_| w.set_focus()),
        "minimize" => w.minimize(),
        _ => {
            app.exit(0);
            Ok(())
        }
    };
}
