//! Roblox screenshots (Pictures\Roblox): listed for the gallery, which shows them straight from the
//! disk through the asset protocol (only that folder is let through). Deleting moves a picture
//! aside first, so it can be undone; what's still aside at the next start goes to the Recycle Bin.

use crate::util::{data_dir, Ctx, Res};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub path: String,
    pub file: String,
    /// when it was taken (the file's time), unix seconds
    pub at: u64,
    pub size: u64,
}

/// Where Roblox saves screenshots: the Pictures folder (wherever Windows keeps it, OneDrive too) + Roblox.
pub fn folder() -> Option<PathBuf> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Com::CoTaskMemFree;
        use windows::Win32::UI::Shell::{FOLDERID_Pictures, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
        let p = SHGetKnownFolderPath(&FOLDERID_Pictures, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        return s.map(|s| PathBuf::from(s).join("Roblox"));
    }
    #[cfg(not(windows))]
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Pictures").join("Roblox"))
}

fn trash() -> PathBuf {
    data_dir().join("ShotTrash")
}

/// At start: lets the gallery read the screenshots folder, and empties the undo corner into the Recycle Bin.
pub fn start(app: &AppHandle) {
    if let Some(dir) = folder() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = app.asset_protocol_scope().allow_directory(&dir, true);
    }
    std::thread::spawn(|| {
        if let Ok(rd) = std::fs::read_dir(trash()) {
            for e in rd.flatten() {
                recycle(&e.path());
            }
        }
    });
}

#[tauri::command]
pub fn shots_list() -> Vec<Shot> {
    let Some(dir) = folder() else { return Vec::new() };
    let Ok(rd) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut out: Vec<Shot> = rd
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let ext = p.extension()?.to_string_lossy().to_ascii_lowercase();
            if !["png", "jpg", "jpeg"].contains(&ext.as_str()) {
                return None;
            }
            let m = e.metadata().ok()?;
            let at = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
            Some(Shot { path: p.to_string_lossy().into_owned(), file: e.file_name().to_string_lossy().into_owned(), at, size: m.len() })
        })
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out
}

#[tauri::command]
pub fn shots_folder() -> Res<()> {
    let dir = folder().ok_or("Не удалось открыть папку")?;
    std::fs::create_dir_all(&dir).ctx("Не удалось открыть папку")?;
    tauri_plugin_opener::open_path(dir.to_string_lossy().to_string(), None::<&str>).map_err(|_| "Не удалось открыть папку".into())
}

/// Shows the picture in Explorer.
#[tauri::command]
pub fn shots_reveal(path: String) -> Res<()> {
    let p = inside(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(p).map_err(|_| "Не удалось открыть папку".into())
}

/// Deletes (moves aside, so "Undo" can put it back).
#[tauri::command]
pub fn shots_delete(path: String) -> Res<()> {
    let p = inside(&path)?;
    std::fs::create_dir_all(trash()).ctx("Папка AniBlox")?;
    let name = p.file_name().ok_or("Файл не найден")?;
    std::fs::rename(&p, trash().join(name)).ctx("Не удалось убрать файл")
}

/// Undo of a delete.
#[tauri::command]
pub fn shots_restore(file: String) -> Res<()> {
    let name = std::path::Path::new(&file).file_name().ok_or("Файл не найден")?.to_owned();
    let dir = folder().ok_or("Файл не найден")?;
    std::fs::rename(trash().join(&name), dir.join(&name)).ctx("Не удалось восстановить файл")
}

/// Starts a drag of the picture out of the window (into Discord, a video editor, a folder…).
#[tauri::command]
pub async fn shots_drag(window: tauri::WebviewWindow, path: String) -> Res<bool> {
    let p = inside(&path)?;
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        let w = window.clone();
        window
            .run_on_main_thread(move || {
                let tx2 = tx.clone();
                let started = drag::start_drag(
                    &w,
                    drag::DragItem::Files(vec![p]),
                    drag::Image::Raw(Vec::new()),
                    move |result, _| {
                        let _ = tx2.send(matches!(result, drag::DragResult::Dropped));
                    },
                    drag::Options::default(),
                );
                if started.is_err() {
                    let _ = tx.send(false);
                }
            })
            .ctx("Перетаскивание")?;
        return Ok(tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(false)).await.unwrap_or(false));
    }
    #[cfg(not(windows))]
    {
        let _ = (window, p);
        Ok(false)
    }
}

/// Only pictures in the screenshots folder: the commands take paths from the page.
fn inside(path: &str) -> Res<PathBuf> {
    let dir = folder().ok_or("Файл не найден")?;
    let p = PathBuf::from(path);
    let ok = p.parent().map(|d| d == dir).unwrap_or(false) && p.is_file();
    if ok { Ok(p) } else { Err("Файл не найден".into()) }
}

/// Into the Recycle Bin (not gone for good).
fn recycle(p: &std::path::Path) {
    #[cfg(windows)]
    unsafe {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::{SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE, SHFILEOPSTRUCTW};
        // the list of paths ends with two zeros
        let mut wide: Vec<u16> = p.as_os_str().encode_wide_lossy();
        wide.push(0);
        wide.push(0);
        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide.as_ptr()),
            fFlags: (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0) as u16,
            ..Default::default()
        };
        let _ = SHFileOperationW(&mut op);
    }
    #[cfg(not(windows))]
    let _ = std::fs::remove_file(p);
}

#[cfg(windows)]
trait WideLossy {
    fn encode_wide_lossy(&self) -> Vec<u16>;
}
#[cfg(windows)]
impl WideLossy for std::ffi::OsStr {
    fn encode_wide_lossy(&self) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        self.encode_wide().collect()
    }
}
