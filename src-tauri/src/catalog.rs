//! The mod catalog: a list on the AniBlox site (aniblox.pages.dev/api/mods — AniBlox's own mods
//! plus the open marketplace of Kliko's mod loader). An installed mod is unpacked into
//! %LOCALAPPDATA%\AniBlox\CatalogMods\<id>\ (only the data files the Mods folder accepts too) and
//! lies over the Roblox version folder while it is on in the mod picks (`mods.catalog`).

use crate::settings::{ModSettings, SettingsStore};
use crate::util::{data_dir, Ctx, Res};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::PathBuf;

const LIST: &str = "https://aniblox.pages.dev/api/mods";
/// where catalog files may come from
const HOSTS: [&str; 4] = ["aniblox.pages.dev", "raw.githubusercontent.com", "github.com", "objects.githubusercontent.com"];
const MAX_ZIP: u64 = 200 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CatalogMod {
    pub id: String,
    pub name: String,
    pub author: String,
    pub description: String,
    pub download: String,
    pub thumbnail: String,
    pub source: String,
    /// filled in by AniBlox: unpacked on this PC
    pub installed: bool,
}

#[derive(Deserialize)]
struct List {
    mods: Vec<CatalogMod>,
}

pub fn root() -> PathBuf {
    data_dir().join("CatalogMods")
}

/// "kliko/pink-sky" → a safe folder name
fn folder(id: &str) -> PathBuf {
    root().join(id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect::<String>())
}

/// Files of the installed mods that are on, in the order of the picks: (relative path, file).
pub fn files(m: &ModSettings) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    for id in &m.catalog {
        let dir = folder(id);
        let mut all = Vec::new();
        crate::mods::walk_pub(&dir, &dir, &mut all);
        for (rel, p) in all {
            if let Some(r) = crate::mods::clean_rel(&rel) {
                out.push((r, p));
            }
        }
    }
    out
}

#[tauri::command]
pub async fn mods_catalog() -> Res<Vec<CatalogMod>> {
    let r = crate::deploy::http().get(LIST).timeout(std::time::Duration::from_secs(15)).send().await.ctx("Каталог модов недоступен")?;
    let list: List = r.error_for_status().ctx("Каталог модов недоступен")?.json().await.ctx("Каталог модов недоступен")?;
    Ok(list
        .mods
        .into_iter()
        .filter(|m| !m.id.is_empty() && allowed(&m.download))
        .map(|mut m| {
            m.installed = folder(&m.id).is_dir();
            m
        })
        .collect())
}

fn allowed(url: &str) -> bool {
    // https://<host>/… with the host on the list (no user, no port)
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let host = rest.split('/').next().unwrap_or("");
    HOSTS.contains(&host)
}

/// Downloads and unpacks a catalog mod, then turns it on.
#[tauri::command]
pub async fn mods_catalog_install(store: tauri::State<'_, SettingsStore>, id: String, url: String) -> Res<ModSettings> {
    if id.trim().is_empty() || !allowed(&url) {
        return Err("Недопустимый адрес мода".into());
    }
    let r = crate::deploy::http().get(&url).send().await.ctx("Не удалось скачать мод")?.error_for_status().ctx("Не удалось скачать мод")?;
    if r.content_length().unwrap_or(0) > MAX_ZIP {
        return Err("Мод слишком большой".into());
    }
    let bytes = r.bytes().await.ctx("Не удалось скачать мод")?;
    let id2 = id.clone();
    tokio::task::spawn_blocking(move || unpack(&id2, &bytes)).await.map_err(|e| e.to_string())??;
    let mut m = store.get().mods;
    if !m.catalog.contains(&id) {
        m.catalog.push(id);
    }
    Ok(store.patch(serde_json::json!({ "mods": m }))?.mods)
}

fn unpack(id: &str, bytes: &[u8]) -> Res<()> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| "Файл мода повреждён".to_string())?;
    let dir = folder(id);
    let tmp = dir.with_extension("part");
    let _ = std::fs::remove_dir_all(&tmp);
    let mut taken = 0usize;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|_| "Файл мода повреждён".to_string())?;
        if f.is_dir() {
            continue;
        }
        let Some(name) = f.enclosed_name() else { continue };
        let name = name.to_string_lossy().replace('\\', "/");
        // some packs put everything under one top folder: find content/, PlatformContent/, ExtraContent/
        let start = ["content/", "PlatformContent/", "ExtraContent/"].iter().filter_map(|p| name.to_ascii_lowercase().find(&p.to_ascii_lowercase())).min();
        let Some(start) = start else { continue };
        let Some(rel) = crate::mods::clean_rel(&name[start..]) else { continue };
        let to = tmp.join(&rel);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).ctx("Папка каталога модов")?;
        }
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).map_err(|_| "Файл мода повреждён".to_string())?;
        std::fs::write(&to, buf).ctx("Папка каталога модов")?;
        taken += 1;
    }
    if taken == 0 {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("В архиве нет файлов модов".into());
    }
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::rename(&tmp, &dir).ctx("Папка каталога модов")?;
    Ok(())
}

/// Turns the mod off and deletes its files.
#[tauri::command]
pub fn mods_catalog_remove(store: tauri::State<'_, SettingsStore>, id: String) -> Res<ModSettings> {
    let mut m = store.get().mods;
    m.catalog.retain(|x| x != &id);
    let out = store.patch(serde_json::json!({ "mods": m }))?.mods;
    let _ = std::fs::remove_dir_all(folder(&id));
    Ok(out)
}

/// A mod the AniBlox site asked to show (aniblox://mod/<id>), until the launcher window takes it.
static PENDING: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// `aniblox://mod/kliko/pink-sky` among the command-line arguments → "kliko/pink-sky".
pub fn link_mod<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    let arg = args.into_iter().skip(1).find(|a| a.to_ascii_lowercase().starts_with("aniblox://"))?;
    let rest = arg["aniblox://".len()..].trim_end_matches('/');
    let id = rest.strip_prefix("mod/")?.replace("%2F", "/").replace("%2f", "/");
    let ok = !id.is_empty() && id.len() <= 120 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c)) && !id.contains("..");
    ok.then_some(id)
}

/// Opens the launcher on the catalog with that mod in view (nothing is installed without a click).
pub fn show(app: &tauri::AppHandle, id: String) {
    use tauri::Emitter;
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(id.clone());
    crate::ui::open_main(app);
    let _ = app.emit("open-mod", id);
}

#[tauri::command]
pub fn mods_catalog_pending() -> Option<String> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).take()
}
