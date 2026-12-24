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
    pub name_ru: String,
    pub description_ru: String,
    /// separate files instead of a zip: each one put at its path
    pub files: Vec<CatalogFile>,
    /// mods of one group replace the same files: one of them is on at a time
    pub group: String,
    /// what the mod changes, by kind (see `kind_of`) → number of files; empty = not known
    pub parts: std::collections::BTreeMap<String, u32>,
    /// filled in by AniBlox: unpacked on this PC
    pub installed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct CatalogFile {
    pub url: String,
    pub path: String,
}

#[derive(Deserialize)]
struct List {
    mods: Vec<CatalogMod>,
}

pub fn root() -> PathBuf {
    data_dir().join("CatalogMods")
}

/// What a Roblox file is, for the catalog's filters and for installing a part of a pack:
/// sky | cursor | shiftlock | death | sound | font | icons | other.
pub fn kind_of(rel: &str) -> &'static str {
    let l = rel.replace('\\', "/").trim_start_matches('/').to_ascii_lowercase();
    if l.starts_with("platformcontent/pc/textures/sky/") {
        "sky"
    } else if l.starts_with("content/textures/cursors/") {
        "cursor"
    } else if l.starts_with("content/textures/mouselockedcursor") {
        "shiftlock"
    } else if l == "content/sounds/ouch.ogg" || l.starts_with("content/sounds/oof") {
        "death"
    } else if l.starts_with("content/sounds/") {
        "sound"
    } else if l.starts_with("content/fonts/") {
        "font"
    } else if l.starts_with("content/textures/") || l.starts_with("extracontent/") {
        "icons"
    } else {
        "other"
    }
}

fn wanted(rel: &str, parts: &[String]) -> bool {
    parts.is_empty() || parts.iter().any(|p| p == kind_of(rel))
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

/// Entries installed on this PC: a mod id, or "<id>#<kind>" for one part of a pack.
fn installed_ids() -> Vec<String> {
    crate::util::read_json(&root().join("installed.json")).unwrap_or_default()
}

fn set_installed(id: &str, on: bool) {
    let mut list = installed_ids();
    list.retain(|x| x != id);
    if on {
        list.push(id.to_string());
    }
    let _ = std::fs::create_dir_all(root());
    let _ = crate::util::write_json(&root().join("installed.json"), &list);
}

#[derive(Serialize)]
pub struct CatalogList {
    pub mods: Vec<CatalogMod>,
    /// installed entries (mods and parts of packs)
    pub installed: Vec<String>,
}

#[tauri::command]
pub async fn mods_catalog() -> Res<CatalogList> {
    let r = crate::deploy::http().get(LIST).timeout(std::time::Duration::from_secs(15)).send().await.ctx("Каталог модов недоступен")?;
    let list: List = r.error_for_status().ctx("Каталог модов недоступен")?.json().await.ctx("Каталог модов недоступен")?;
    let mods: Vec<CatalogMod> = list
        .mods
        .into_iter()
        .filter(|m| !m.id.is_empty() && (allowed(&m.download) || (!m.files.is_empty() && m.files.iter().all(|f| allowed(&f.url)))))
        .map(|mut m| {
            m.installed = folder(&m.id).is_dir();
            m
        })
        .collect();
    // entries installed by this version are listed; whole mods from before are found by their folder
    let mut installed: Vec<String> = installed_ids().into_iter().filter(|id| folder(id).is_dir()).collect();
    for m in &mods {
        if m.installed && !installed.contains(&m.id) {
            installed.push(m.id.clone());
        }
    }
    Ok(CatalogList { mods, installed })
}

fn allowed(url: &str) -> bool {
    // https://<host>/… with the host on the list (no user, no port)
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let host = rest.split('/').next().unwrap_or("");
    HOSTS.contains(&host)
}

/// Downloads and unpacks a catalog mod, then turns it on (and turns off the others of its group).
#[tauri::command]
pub async fn mods_catalog_install(store: tauri::State<'_, SettingsStore>, id: String, url: String, files: Option<Vec<CatalogFile>>, group: Option<String>, parts: Option<Vec<String>>) -> Res<ModSettings> {
    let files = files.unwrap_or_default();
    // only these kinds of files (a part of a pack, or a pack without its outdated parts)
    let parts = parts.unwrap_or_default();
    if id.trim().is_empty() || (files.is_empty() && !allowed(&url)) || files.iter().any(|f| !allowed(&f.url)) {
        return Err("Недопустимый адрес мода".into());
    }
    if files.is_empty() {
        let bytes = fetch(&url).await?;
        let (id2, parts2) = (id.clone(), parts.clone());
        tokio::task::spawn_blocking(move || unpack(&id2, &bytes, &parts2)).await.map_err(|e| e.to_string())??;
    } else {
        let mut got = Vec::new();
        for f in &files {
            let rel = crate::mods::clean_rel(&f.path).ok_or_else(|| "Недопустимый путь в моде".to_string())?;
            if wanted(&rel, &parts) {
                got.push((rel, fetch(&f.url).await?));
            }
        }
        if got.is_empty() {
            return Err("В моде нет файлов этого вида".into());
        }
        let dir = folder(&id);
        let tmp = dir.with_extension("part");
        let _ = std::fs::remove_dir_all(&tmp);
        for (rel, bytes) in got {
            let to = tmp.join(&rel);
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent).ctx("Папка каталога модов")?;
            }
            std::fs::write(&to, bytes).ctx("Папка каталога модов")?;
        }
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&tmp, &dir).ctx("Папка каталога модов")?;
    }
    set_installed(&id, true);
    let mut m = store.get().mods;
    // the launcher turns off what this one replaces (one sky, one cursor…) before asking to install
    let _ = group;
    if !m.catalog.contains(&id) {
        m.catalog.push(id);
    }
    let next = store.patch(serde_json::json!({ "mods": m }))?;
    let s2 = next.clone();
    std::thread::spawn(move || crate::mods::refresh(&s2));
    Ok(next.mods)
}

async fn fetch(url: &str) -> Res<Vec<u8>> {
    let r = crate::deploy::http().get(url).send().await.ctx("Не удалось скачать мод")?.error_for_status().ctx("Не удалось скачать мод")?;
    if r.content_length().unwrap_or(0) > MAX_ZIP {
        return Err("Мод слишком большой".into());
    }
    Ok(r.bytes().await.ctx("Не удалось скачать мод")?.to_vec())
}

fn unpack(id: &str, bytes: &[u8], parts: &[String]) -> Res<()> {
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
        if !wanted(&rel, parts) {
            continue;
        }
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
    let next = store.patch(serde_json::json!({ "mods": m }))?;
    // put the originals back first, then drop the files
    crate::mods::refresh(&next);
    let _ = std::fs::remove_dir_all(folder(&id));
    set_installed(&id, false);
    Ok(next.mods)
}

/// A mod the AniBlox site asked to show (aniblox://mod/<id>), until the launcher window takes it.
static PENDING: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// %XX escapes of a link (ASCII only; anything else is left as it is).
pub fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `aniblox://mod/kliko/pink-sky`, `aniblox://set/<data>` or `aniblox://outfit/<data>` among the command-line arguments → "mod/kliko/pink-sky", "set/<data>"…
pub fn link_mod<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    let arg = args.into_iter().skip(1).find(|a| a.to_ascii_lowercase().starts_with("aniblox://"))?;
    let rest = arg["aniblox://".len()..].trim_end_matches('/');
    let (kind, body) = rest.split_once('/')?;
    match kind.to_ascii_lowercase().as_str() {
        // a catalog entry: "<source>/<id>" or "<source>/<id>#<kind>"
        "mod" => {
            let id = pct_decode(body);
            let ok = !id.is_empty() && id.len() <= 120 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_./#".contains(c)) && !id.contains("..");
            ok.then(|| format!("mod/{id}"))
        }
        // a shared mod set or outfit: base64url JSON, read by the window
        "set" | "outfit" => {
            let ok = !body.is_empty() && body.len() <= 8000 && body.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            ok.then(|| format!("{}/{body}", kind.to_ascii_lowercase()))
        }
        _ => None,
    }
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

/// New catalog mods: checked a while after start and then every 6 hours; new ids go to the bell
/// as one quiet line. The first check only remembers what is there.
pub fn watch(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(90)).await;
        loop {
            check_new(&app).await;
            tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
        }
    });
}

async fn check_new(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Ok(r) = crate::deploy::http().get(LIST).timeout(std::time::Duration::from_secs(15)).send().await else { return };
    let Ok(list) = r.json::<List>().await else { return };
    if list.mods.is_empty() {
        return;
    }
    let path = crate::util::data_dir().join("catalog-seen.json");
    let seen: Option<Vec<String>> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let ids: Vec<String> = list.mods.iter().map(|m| m.id.clone()).collect();
    if let Some(seen) = &seen {
        let fresh: Vec<&CatalogMod> = list.mods.iter().filter(|m| !seen.contains(&m.id)).collect();
        if let Some(first) = fresh.first() {
            let ru = app.state::<crate::settings::SettingsStore>().get().is_ru();
            let names = fresh.iter().take(3).map(|m| if ru && !m.name_ru.is_empty() { m.name_ru.clone() } else { m.name.clone() }).collect();
            crate::notify::new_mods(app, crate::notify::ModsNote { id: first.id.clone(), names, count: fresh.len(), icon: first.thumbnail.clone() });
        }
    }
    // ids are never forgotten: a source that is down for a while must not make its mods "new" again
    let mut keep: Vec<String> = seen.unwrap_or_default();
    for id in ids {
        if !keep.contains(&id) {
            keep.push(id);
        }
    }
    let _ = crate::util::write_json(&path, &keep);
}
