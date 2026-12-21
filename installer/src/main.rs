//! AniBlox Setup: the installer window in the launcher's own style.
//! The ordinary AniBlox installer is packed inside; it runs silently while this window shows
//! the progress, so the user never sees the grey setup wizard.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use tauri::{WebviewUrl, WebviewWindowBuilder};

const PAYLOAD: &[u8] = include_bytes!(env!("PAYLOAD_PATH"));
const VERSION: &str = env!("ANIBLOX_VERSION");
const PROCESS: &str = "AniBlox.exe";

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

struct Installed {
    version: String,
    exe: Option<PathBuf>,
}

/// What the AniBlox installer recorded in the user's registry (it installs per user).
#[cfg(windows)]
fn installed() -> Option<Installed> {
    use winreg::enums::HKEY_CURRENT_USER;
    let key = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AniBlox").ok()?;
    let version: String = key.get_value("DisplayVersion").unwrap_or_default();
    let dir: String = key.get_value("InstallLocation").unwrap_or_default();
    let dir = dir.trim().trim_matches('"').to_string();
    let bin: String = key.get_value("MainBinaryName").unwrap_or_else(|_| "AniBlox".into());
    let bin = if bin.to_lowercase().ends_with(".exe") { bin } else { format!("{bin}.exe") };
    let exe = (!dir.is_empty()).then(|| PathBuf::from(&dir).join(bin)).filter(|p| p.exists());
    Some(Installed { version, exe })
}
#[cfg(not(windows))]
fn installed() -> Option<Installed> {
    None
}

fn running() -> bool {
    hidden(Command::new("tasklist").args(["/FI", &format!("IMAGENAME eq {PROCESS}"), "/NH"]))
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains(&PROCESS.to_lowercase()))
        .unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    version: String,
    installed: Option<String>,
    running: bool,
    /// started with /P by AniBlox 0.1.3's updater: install right away, then close
    passive: bool,
}

#[tauri::command]
fn info() -> Info {
    Info {
        version: VERSION.into(),
        installed: installed().map(|i| i.version).filter(|v| !v.is_empty()),
        running: running(),
        passive: std::env::args().skip(1).any(|a| a.eq_ignore_ascii_case("/P")),
    }
}

/// Errors are short codes; the window turns them into words in its language.
fn do_install() -> Result<(), String> {
    if PAYLOAD.is_empty() {
        return Err("no-payload".into());
    }
    let tmp = std::env::temp_dir().join(format!("AniBlox_{VERSION}_setup_{}.exe", std::process::id()));
    std::fs::write(&tmp, PAYLOAD).map_err(|_| "write")?;
    if running() {
        // files of a running AniBlox can't be replaced
        let _ = hidden(Command::new("taskkill").args(["/F", "/IM", PROCESS])).status();
        std::thread::sleep(std::time::Duration::from_millis(900));
    }
    let status = Command::new(&tmp).arg("/S").status();
    let _ = std::fs::remove_file(&tmp);
    let status = status.map_err(|_| "run")?;
    if !status.success() {
        return Err(format!("exit:{}", status.code().unwrap_or(-1)));
    }
    match installed() {
        Some(i) if i.version == VERSION => Ok(()),
        _ => Err("verify".into()),
    }
}

#[tauri::command]
async fn install() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(do_install).await.map_err(|_| "run".to_string())?
}

#[tauri::command]
fn launch(app: tauri::AppHandle) -> Result<(), String> {
    let exe = installed().and_then(|i| i.exe).ok_or("not-found")?;
    let mut cmd = Command::new(&exe);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn().map_err(|_| "not-found")?;
    app.exit(0);
    Ok(())
}

fn main() {
    // no WebView2 (a very old Windows 10): this window can't open, so the ordinary installer runs
    // instead — it also sets WebView2 up, which AniBlox itself needs
    if tauri::webview_version().is_err() && !PAYLOAD.is_empty() {
        let tmp = std::env::temp_dir().join(format!("AniBlox_{VERSION}_setup.exe"));
        if std::fs::write(&tmp, PAYLOAD).is_ok() {
            // passes /P on, for AniBlox 0.1.3's updater
            let _ = Command::new(&tmp).args(std::env::args().skip(1)).status();
            let _ = std::fs::remove_file(&tmp);
        }
        return;
    }

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![info, install, launch])
        .setup(|app| {
            // the window's web data goes to Temp, so Setup leaves nothing in AppData
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("AniBlox Setup")
                .inner_size(440.0, 560.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .shadow(true)
                .center()
                .visible(false)
                .background_color(tauri::window::Color(5, 5, 5, 255))
                .data_directory(std::env::temp_dir().join("AniBlox Setup WebView"))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("AniBlox Setup failed to start");
}
