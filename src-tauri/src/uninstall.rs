//! The uninstaller window. Windows' "Apps" list starts `AniBlox.exe --uninstall` (the installer
//! points the entry here, see windows/hooks.nsh). That copy can't delete itself, so it copies
//! AniBlox to Temp and starts the copy with `--uninstall-run <folder>`: the copy shows the
//! window, runs the ordinary uninstaller silently, then removes itself once it closes.
//! The same start also routes `--update-run` to the update window (selfupdate.rs).

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const MAIN_EXE: &str = "AniBlox.exe";

pub(crate) fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Handles the uninstall arguments. true = this process was the uninstaller and must not
/// start the launcher.
pub fn intercept(context: impl FnOnce() -> tauri::Context<tauri::Wry>) -> bool {
    let args: Vec<String> = std::env::args().collect();
    // the update window (see selfupdate.rs): installer, the AniBlox to start afterwards, new version
    if let Some(i) = args.iter().position(|a| a == "--update-run") {
        if let (Some(setup), Some(target)) = (args.get(i + 1), args.get(i + 2)) {
            crate::selfupdate::run_window(PathBuf::from(setup), PathBuf::from(target), args.get(i + 3).cloned().unwrap_or_default(), context());
        }
        return true;
    }
    if let Some(i) = args.iter().position(|a| a == "--uninstall-run") {
        let Some(dir) = args.get(i + 1) else { return true };
        run_window(PathBuf::from(dir), context());
        return true;
    }
    if let Some(i) = args.iter().position(|a| a == "--uninstall") {
        // the ordinary installer's "uninstall before installing" also reads this command and adds its
        // own switches: it waits for the ordinary uninstaller, so it gets exactly that
        if args.iter().any(|a| a.starts_with("_?=")) {
            std::process::exit(pass_through(&args[i + 1..]));
        }
        start_copy();
        return true;
    }
    false
}

/// Runs uninstall.exe with the switches the installer gave and returns its exit code.
fn pass_through(rest: &[String]) -> i32 {
    let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) else { return 2 };
    let mut cmd = Command::new(dir.join("uninstall.exe"));
    // `_?=<folder>` has to stay unquoted and last, even with spaces in the folder
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.raw_arg(rest.join(" "));
    }
    #[cfg(not(windows))]
    cmd.args(rest);
    cmd.status().ok().and_then(|s| s.code()).unwrap_or(2)
}

/// Copies AniBlox to Temp and starts the window from there. If that fails, the ordinary
/// uninstaller opens instead, so AniBlox can always be removed.
fn start_copy() {
    let Ok(me) = std::env::current_exe() else { return };
    let Some(dir) = me.parent().map(Path::to_path_buf) else { return };
    let copy = std::env::temp_dir().join(format!("AniBlox-uninstall-{}.exe", std::process::id()));
    let started = std::fs::copy(&me, &copy).is_ok() && Command::new(&copy).arg("--uninstall-run").arg(&dir).current_dir(std::env::temp_dir()).spawn().is_ok();
    if !started {
        // /WIZARD: the ordinary uninstaller must not send us back here (see windows/hooks.nsh)
        let _ = Command::new(dir.join("uninstall.exe")).arg("/WIZARD").spawn();
    }
}

/// "Uninstall AniBlox" in the settings: the same window as from Windows' Apps list.
#[tauri::command]
pub fn open_uninstaller() -> Result<(), String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    Command::new(me).arg("--uninstall").spawn().map_err(|e| e.to_string())?;
    Ok(())
}

struct Target {
    dir: PathBuf,
}

impl Target {
    fn exe(&self) -> PathBuf {
        self.dir.join(MAIN_EXE)
    }
}

fn web_dir() -> PathBuf {
    std::env::temp_dir().join("AniBlox Uninstall WebView")
}

fn run_window(dir: PathBuf, context: tauri::Context<tauri::Wry>) {
    let app = tauri::Builder::default()
        .manage(Target { dir })
        .invoke_handler(tauri::generate_handler![un_info, un_data_size, un_run, un_window])
        .setup(|app| {
            // web data in Temp: nothing is left behind in AppData
            WebviewWindowBuilder::new(app, "uninstall", WebviewUrl::App("uninstall/index.html".into()))
                .title("AniBlox Uninstall")
                .inner_size(440.0, 560.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .shadow(true)
                .center()
                .visible(false)
                .background_color(tauri::window::Color(5, 5, 5, 255))
                .data_directory(web_dir())
                .build()?;
            Ok(())
        })
        .build(context);
    let Ok(app) = app else { return };
    app.run(|_, event| {
        if let RunEvent::Exit = event {
            remove_self_later();
        }
    });
}

/// The copy in Temp and its web data go away a couple of seconds after the window closes.
fn remove_self_later() {
    let Ok(me) = std::env::current_exe() else { return };
    if !me.starts_with(std::env::temp_dir()) {
        return;
    }
    let script = format!("/C ping 127.0.0.1 -n 3 >nul & del /f /q \"{}\" & rmdir /s /q \"{}\"", me.display(), web_dir().display());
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

pub(crate) fn running(name: &str) -> bool {
    hidden(Command::new("tasklist").args(["/FI", &format!("IMAGENAME eq {name}"), "/NH"]))
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains(&name.to_lowercase()))
        .unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    version: String,
    installed: bool,
    running: bool,
    /// where settings, mods and Roblox stay if they're kept
    data_path: String,
}

#[tauri::command]
fn un_info(t: tauri::State<'_, Target>) -> Info {
    Info {
        version: env!("CARGO_PKG_VERSION").into(),
        installed: t.dir.join("uninstall.exe").exists(),
        running: running(MAIN_EXE),
        data_path: crate::util::data_dir().display().to_string(),
    }
}

fn dir_size(p: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(p) else { return 0 };
    rd.flatten()
        .map(|e| match e.file_type() {
            Ok(ft) if ft.is_dir() => dir_size(&e.path()),
            Ok(ft) if ft.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

/// Folders "also delete settings and Roblox" removes: AniBlox's own data (Roblox lives in it
/// unless moved) and Roblox's versions folder when it was moved somewhere else.
fn data_folders() -> Vec<PathBuf> {
    let data = crate::util::data_dir();
    let settings = crate::settings::SettingsStore::load().get();
    let mut v = vec![data.clone()];
    let versions = crate::deploy::versions_dir(&settings);
    if !versions.starts_with(&data) {
        // only the Versions folder: the player picked the folder around it
        v.push(versions);
    }
    v
}

/// Size of what "also delete" would remove (counted in the background: Roblox has thousands of files).
#[tauri::command]
async fn un_data_size() -> u64 {
    tauri::async_runtime::spawn_blocking(|| data_folders().iter().map(|p| dir_size(p)).sum()).await.unwrap_or(0)
}

#[tauri::command]
fn un_window(app: tauri::AppHandle, action: String) {
    let Some(w) = app.get_webview_window("uninstall") else { return };
    let _ = match action.as_str() {
        "show" => w.show().and_then(|_| w.set_focus()),
        "minimize" => w.minimize(),
        _ => {
            app.exit(0);
            Ok(())
        }
    };
}

/// Errors are short codes; the window puts them into words.
#[tauri::command]
async fn un_run(t: tauri::State<'_, Target>, remove_data: bool) -> Result<(), String> {
    let dir = t.dir.clone();
    let exe = t.exe();
    tauri::async_runtime::spawn_blocking(move || remove(&dir, &exe, remove_data)).await.map_err(|_| "run".to_string())?
}

fn remove(dir: &Path, exe: &Path, remove_data: bool) -> Result<(), String> {
    let uninstaller = dir.join("uninstall.exe");
    if !uninstaller.exists() {
        return Err("missing".into());
    }
    // Roblox's files can't be deleted while it runs from them
    if remove_data && crate::procs::roblox_running() {
        return Err("roblox".into());
    }
    // AniBlox (also the one in the tray) holds its files
    if running(MAIN_EXE) {
        let _ = hidden(Command::new("taskkill").args(["/F", "/IM", MAIN_EXE])).status();
        std::thread::sleep(std::time::Duration::from_millis(900));
    }
    give_back(exe);

    // the ordinary uninstaller, silently; `_?=` keeps it in place so we can wait for it
    let mut cmd = Command::new(&uninstaller);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.raw_arg(format!("/S{} _?={}", if remove_data { " /DELETEAPPDATA" } else { "" }, dir.display()));
    }
    let status = hidden(&mut cmd).status().map_err(|_| "run")?;
    if !status.success() {
        return Err(format!("exit:{}", status.code().unwrap_or(-1)));
    }
    // with `_?=` it leaves itself behind
    let _ = std::fs::remove_file(&uninstaller);
    if remove_data {
        for f in data_folders() {
            let _ = std::fs::remove_dir_all(f);
        }
    }
    // empty now unless settings and Roblox stayed in it (AniBlox's data folder is its install folder)
    let _ = std::fs::remove_dir(dir);
    if exe.exists() {
        return Err("verify".into());
    }
    Ok(())
}

/// Roblox links and the "Roblox Player" shortcuts go back to the stock Roblox: left pointing at
/// a deleted AniBlox, "Play" on the website would do nothing.
fn give_back(exe: &Path) {
    let me = exe.to_string_lossy().into_owned();
    if points_here(&me) {
        let _ = crate::protocol::unregister();
    }
    crate::protocol::unregister_own();
    let _ = crate::shortcuts::give_back_from(&me);
}

#[cfg(windows)]
fn points_here(me: &str) -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    let hkcu = winreg::RegKey::predef(HKEY_CURRENT_USER);
    crate::protocol::SCHEMES.iter().any(|s| {
        hkcu.open_subkey(format!(r"Software\Classes\{s}\shell\open\command"))
            .and_then(|k| k.get_value::<String, _>(""))
            .map(|v| v.to_lowercase().contains(&me.to_lowercase()))
            .unwrap_or(false)
    })
}
#[cfg(not(windows))]
fn points_here(_me: &str) -> bool {
    false
}
