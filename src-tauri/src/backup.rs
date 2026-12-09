//! A copy of AniBlox's settings in one file (.aniblox, a zip): settings, flag profiles and their
//! games, own mod files, pictures and play history. Never the signed-in accounts, and nothing
//! tied to this PC (the Roblox folder, caches).

use crate::settings::SettingsStore;
use crate::util::{data_dir, Ctx, Res};
use serde_json::Value;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::Manager;

const MARK: &str = "aniblox-backup.json";
/// single files and folders (relative to the AniBlox folder) that go into a copy
const FILES: [&str; 3] = ["settings.json", "fflags.json", "history.json"];
const DIRS: [&str; 2] = ["Mods", "Assets"];
/// settings that describe this PC rather than the player's taste
const LOCAL_KEYS: [&str; 3] = ["installDir", "lastClean", "autostart"];

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
            } else {
                out.push(p);
            }
        }
    }
}

// async: file work stays off the window thread
#[tauri::command]
pub async fn backup_export(path: String) -> Res<()> {
    let root = data_dir();
    let file = std::fs::File::create(&path).ctx("Не удалось создать файл копии")?;
    let mut zip = zip::ZipWriter::new(file);
    let opt = zip::write::SimpleFileOptions::default();
    let mark = serde_json::json!({ "app": "AniBlox", "version": env!("CARGO_PKG_VERSION") });
    zip.start_file(MARK, opt).ctx("Копия")?;
    zip.write_all(mark.to_string().as_bytes()).ctx("Копия")?;

    for name in FILES {
        let Ok(mut bytes) = std::fs::read(root.join(name)) else { continue };
        if name == "settings.json" {
            let mut v: Value = serde_json::from_slice(&bytes).unwrap_or_default();
            if let Some(o) = v.as_object_mut() {
                for k in LOCAL_KEYS {
                    o.remove(k);
                }
            }
            bytes = serde_json::to_vec_pretty(&v).ctx("Копия")?;
        }
        zip.start_file(name, opt).ctx("Копия")?;
        zip.write_all(&bytes).ctx("Копия")?;
    }
    for dir in DIRS {
        let mut files = Vec::new();
        walk(&root.join(dir), &mut files);
        for f in files {
            let Ok(rel) = f.strip_prefix(&root) else { continue };
            let name = rel.to_string_lossy().replace('\\', "/");
            let bytes = std::fs::read(&f).ctx("Копия")?;
            zip.start_file(name, opt).ctx("Копия")?;
            zip.write_all(&bytes).ctx("Копия")?;
        }
    }
    zip.finish().ctx("Не удалось дописать файл копии")?;
    Ok(())
}

/// Whether a path inside the copy is one AniBlox would have written (and safe to extract).
fn allowed(name: &str) -> bool {
    if name.contains("..") || name.starts_with('/') || name.contains(':') {
        return false;
    }
    FILES.contains(&name) || DIRS.iter().any(|d| name.starts_with(&format!("{d}/")))
}

// async: file work stays off the window thread
#[tauri::command]
pub async fn backup_import(app: tauri::AppHandle, path: String) -> Res<()> {
    let file = std::fs::File::open(&path).ctx("Не удалось открыть файл")?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| "Это не копия настроек AniBlox".to_string())?;
    if zip.by_name(MARK).is_err() {
        return Err("Это не копия настроек AniBlox".into());
    }
    let root = data_dir();
    let store = app.state::<SettingsStore>();
    let mut settings_patch: Option<Value> = None;
    // the copy replaces own mods and pictures entirely
    for dir in DIRS {
        let _ = std::fs::remove_dir_all(root.join(dir));
    }
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).ctx("Копия повреждена")?;
        let name = entry.name().to_string();
        if entry.is_dir() || !allowed(&name) {
            continue;
        }
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).ctx("Копия повреждена")?;
        if name == "settings.json" {
            // goes through the settings store so this PC's own values (Roblox folder) stay
            let mut v: Value = serde_json::from_slice(&bytes).map_err(|_| "Настройки в копии повреждены".to_string())?;
            if let Some(o) = v.as_object_mut() {
                for k in LOCAL_KEYS {
                    o.remove(k);
                }
            }
            settings_patch = Some(v);
            continue;
        }
        let out = root.join(&name);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).ctx("Папка AniBlox")?;
        }
        std::fs::write(&out, bytes).ctx("Не удалось восстановить файл")?;
    }
    if let Some(p) = settings_patch {
        store.patch(p)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_known_paths_are_restored() {
        assert!(allowed("settings.json"));
        assert!(allowed("Mods/death.ogg"));
        assert!(allowed("Assets/hero.png"));
        assert!(!allowed("accounts.bin"));
        assert!(!allowed("install.json"));
        assert!(!allowed("Mods/../accounts.bin"));
        assert!(!allowed("/etc/passwd"));
        assert!(!allowed("C:/Windows/x"));
    }
}
