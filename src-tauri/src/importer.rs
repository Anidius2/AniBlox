//! Moving over from Bloxstrap or Fishstrap: their Fast Flags become a flag profile, their
//! file mods (the Modifications folder) go into AniBlox's mods. Nothing of theirs is changed.
//!
//! Both keep everything in one folder (by default %LOCALAPPDATA%\Bloxstrap or \Fishstrap; the
//! real one is in their Windows uninstall entry): Modifications\ClientSettings\ClientAppSettings.json
//! holds the flags, the rest of Modifications mirrors the Roblox version folder, like AniBlox's Mods.

use crate::settings::SettingsStore;
use crate::util::{local_appdata, read_json, Ctx, Res};
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

const APPS: [&str; 2] = ["Bloxstrap", "Fishstrap"];
/// Bloxstrap keeps a custom font here; AniBlox takes it as its own "custom" font so that every
/// font family of the game points at it.
const FONT: &str = "content/fonts/CustomFont.ttf";

fn base(app: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        let key = format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{app}");
        if let Ok(k) = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(key) {
            if let Ok(dir) = k.get_value::<String, _>("InstallLocation") {
                let p = PathBuf::from(dir);
                if p.join("Modifications").is_dir() {
                    return Some(p);
                }
            }
        }
    }
    let p = local_appdata().join(app);
    p.join("Modifications").is_dir().then_some(p)
}

fn flags_of(base: &Path) -> Map<String, Value> {
    let flags: Option<Map<String, Value>> = read_json(&base.join(r"Modifications\ClientSettings\ClientAppSettings.json"));
    flags
        .unwrap_or_default()
        .into_iter()
        .filter(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .collect()
}

/// Mod files that AniBlox accepts (data files under content / PlatformContent / ExtraContent).
fn mods_of(base: &Path) -> Vec<(String, PathBuf)> {
    let root = base.join("Modifications");
    let mut all = Vec::new();
    walk(&root, &root, &mut all);
    all.into_iter().filter_map(|(rel, p)| crate::mods::clean_rel(&rel).map(|r| (r, p))).collect()
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            walk(root, &p, out);
        } else if let Ok(rel) = p.strip_prefix(root) {
            out.push((rel.to_string_lossy().into_owned(), p));
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSource {
    pub app: String,
    pub flags: usize,
    pub mods: usize,
}

/// Bloxstrap / Fishstrap found on this PC with something to take over.
#[tauri::command]
pub async fn import_sources() -> Vec<ImportSource> {
    APPS.iter()
        .filter_map(|app| {
            let b = base(app)?;
            let s = ImportSource { app: app.to_string(), flags: flags_of(&b).len(), mods: mods_of(&b).len() };
            (s.flags + s.mods > 0).then_some(s)
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// the flag profile made (empty when there were no flags)
    pub profile: String,
    pub flags: usize,
    pub mods: usize,
}

#[tauri::command]
pub async fn import_run(app: tauri::AppHandle, store: tauri::State<'_, SettingsStore>, from: String) -> Res<ImportResult> {
    use tauri::Emitter;
    let name = APPS.iter().find(|a| a.eq_ignore_ascii_case(&from)).ok_or("Неизвестный лаунчер")?;
    let b = base(name).ok_or_else(|| format!("{name} не найден"))?;

    // flags → a new profile named after the launcher, made active
    let flags = flags_of(&b);
    let mut profile = String::new();
    if !flags.is_empty() {
        let mut fs = crate::fflags::load();
        profile = name.to_string();
        let mut n = 2;
        while fs.profiles.contains_key(&profile) {
            profile = format!("{name} {n}");
            n += 1;
        }
        fs.profiles.insert(profile.clone(), flags.clone());
        fs.active = profile.clone();
        crate::fflags::fflags_save(fs)?;
        let _ = app.emit("fflags", ());
    }

    // mod files → AniBlox's Mods folder (the font → AniBlox's own custom font)
    let mods = mods_of(&b);
    let dest = crate::mods::mods_dir();
    for (rel, src) in &mods {
        if rel.eq_ignore_ascii_case(FONT) {
            let assets = crate::mods::assets_dir();
            std::fs::create_dir_all(&assets).ctx("Папка AniBlox")?;
            if let Ok(rd) = std::fs::read_dir(&assets) {
                for e in rd.flatten() {
                    if e.path().is_file() && e.path().file_stem().map(|s| s == "font").unwrap_or(false) {
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
            std::fs::copy(src, assets.join("font.ttf")).ctx("Не удалось перенести шрифт")?;
            let mut m = store.get().mods;
            m.font = "custom".into();
            store.patch(serde_json::json!({ "mods": m }))?;
            continue;
        }
        let to = dest.join(rel.replace('/', "\\"));
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).ctx("Папка модов")?;
        }
        std::fs::copy(src, &to).ctx(&format!("Не удалось перенести {rel}"))?;
    }
    Ok(ImportResult { profile, flags: flags.len(), mods: mods.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bloxstrap_folder() {
        let b = std::env::temp_dir().join("aniblox-import-test");
        let _ = std::fs::remove_dir_all(&b);
        let m = b.join("Modifications");
        std::fs::create_dir_all(m.join("ClientSettings")).unwrap();
        std::fs::create_dir_all(m.join("content").join("sounds")).unwrap();
        std::fs::write(m.join("ClientSettings").join("ClientAppSettings.json"), r#"{"FIntDebugForceMSAASamples":"4","bad name":"1"}"#).unwrap();
        std::fs::write(m.join("content").join("sounds").join("ouch.ogg"), b"x").unwrap();
        std::fs::write(m.join("RobloxPlayerBeta.dll"), b"x").unwrap();
        let flags = flags_of(&b);
        assert_eq!(flags.len(), 1);
        let mods = mods_of(&b);
        assert_eq!(mods.len(), 1);
        assert_eq!(mods[0].0, "content/sounds/ouch.ogg");
    }
}
