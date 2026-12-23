//! Studio mode: the same AniBlox, turned towards Roblox Studio.
//! - finds Studio (or installs it with Roblox's own installer, after the player agrees);
//! - opens published places and local files in Studio (Studio's documented command line);
//! - lists the player's own games and the games of groups they can manage;
//! - keeps local place files safe: Studio's auto-saves and AniBlox's own timed backups;
//! - plugins: switch them on and off, plugin profiles;
//! - follows which project Studio has open: Discord status and time per project;
//! - uploads images, sounds and models through the player's own Open Cloud key;
//! - starts and stops `rojo serve` for a project folder.
//! Nothing here touches Studio's memory or files other than the plugin folder and the place
//! files the player chose.

use crate::util::{data_dir, local_appdata, read_json, write_json, Ctx, Res};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub const STUDIO_EXE: &str = "RobloxStudioBeta.exe";

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn mtime(p: &Path) -> u64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// A plain file name, nothing that could point elsewhere.
fn plain_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':']) && name != "." && name != ".." && !name.starts_with('.')
}

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn is_place_file(p: &Path) -> bool {
    matches!(ext_of(p).as_str(), "rbxl" | "rbxlx")
}

// ───────────────────────────── what AniBlox remembers ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Recent {
    /// "place" (published) or "file" (local .rbxl)
    pub kind: String,
    pub place_id: u64,
    pub universe_id: u64,
    pub name: String,
    pub icon: String,
    pub path: String,
    /// unix seconds it was last opened from AniBlox
    pub last: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupSettings {
    pub enabled: bool,
    /// at most one backup per file this often, minutes
    pub every_min: u32,
    /// backups kept per file
    pub keep: u32,
}

impl Default for BackupSettings {
    fn default() -> Self {
        Self { enabled: true, every_min: 10, keep: 20 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
struct Store {
    recent: Vec<Recent>,
    /// local files on the "Files" list; these are the ones that get backed up
    pinned: Vec<String>,
    backup: BackupSettings,
    /// profile name → plugin file names that are on in it
    plugin_profiles: BTreeMap<String, Vec<String>>,
    active_profile: String,
    /// Discord status while Studio is open
    discord: bool,
    /// Open Cloud key, encrypted with Windows DPAPI, base64
    key: String,
    /// group the uploads go to (0 = the player's own account)
    upload_group: u64,
    /// project folders Rojo was started in, newest first
    rojo_folders: Vec<String>,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            recent: Vec::new(),
            pinned: Vec::new(),
            backup: BackupSettings::default(),
            plugin_profiles: BTreeMap::new(),
            active_profile: String::new(),
            discord: true,
            key: String::new(),
            upload_group: 0,
            rojo_folders: Vec::new(),
        }
    }
}

static STORE: Mutex<Option<Store>> = Mutex::new(None);

fn store_path() -> PathBuf {
    data_dir().join("studio.json")
}

fn load() -> Store {
    let mut guard = match STORE.lock() {
        Ok(g) => g,
        Err(_) => return Store::default(),
    };
    if guard.is_none() {
        *guard = Some(read_json(&store_path()).unwrap_or_default());
    }
    guard.clone().unwrap_or_default()
}

fn change(f: impl FnOnce(&mut Store)) -> Res<Store> {
    let mut s = load();
    f(&mut s);
    write_json(&store_path(), &s)?;
    if let Ok(mut g) = STORE.lock() {
        *g = Some(s.clone());
    }
    Ok(s)
}

// ───────────────────────────── finding and installing Studio ─────────────────────────────

fn version_roots() -> Vec<PathBuf> {
    let mut roots = vec![local_appdata().join("Roblox").join("Versions")];
    if let Some(pf) = std::env::var_os("ProgramFiles(x86)") {
        roots.push(PathBuf::from(pf).join("Roblox").join("Versions"));
    }
    roots
}

/// The newest RobloxStudioBeta.exe installed by Roblox's own installer.
pub fn studio_exe() -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = Vec::new();
    for root in version_roots() {
        let direct = root.join(STUDIO_EXE);
        if direct.exists() {
            found.push(direct);
        }
        if let Ok(rd) = std::fs::read_dir(&root) {
            for e in rd.flatten() {
                let exe = e.path().join(STUDIO_EXE);
                if exe.exists() {
                    found.push(exe);
                }
            }
        }
    }
    found.into_iter().max_by_key(|p| mtime(p))
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StudioSession {
    /// the place open in Studio ("" = Studio's start page)
    pub name: String,
    /// unix seconds it was opened
    pub since: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StudioStatus {
    pub installed: bool,
    pub running: bool,
    pub session: Option<StudioSession>,
}

static SESSION: Mutex<Option<StudioSession>> = Mutex::new(None);

pub fn session() -> Option<StudioSession> {
    SESSION.lock().ok().and_then(|s| s.clone())
}

#[tauri::command]
pub fn studio_status() -> StudioStatus {
    StudioStatus {
        installed: studio_exe().is_some(),
        running: !crate::procs::pids_of(STUDIO_EXE).is_empty(),
        session: session(),
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct InstallProgress {
    /// download | install | done | error
    phase: String,
    done: u64,
    total: u64,
    error: Option<String>,
}

fn emit_install(app: &AppHandle, phase: &str, done: u64, total: u64, error: Option<String>) {
    let _ = app.emit("studio:install", InstallProgress { phase: phase.into(), done, total, error });
}

/// Downloads Roblox's official Studio installer and runs it; done once Studio is on disk.
/// Studio then keeps itself up to date, as always.
#[tauri::command]
pub async fn studio_install(app: AppHandle) -> Res<()> {
    if studio_exe().is_some() {
        emit_install(&app, "done", 1, 1, None);
        return Ok(());
    }
    let result = install(&app).await;
    if let Err(e) = &result {
        crate::util::log(format!("Studio install: {e}"));
        emit_install(&app, "error", 0, 0, Some(e.clone()));
    }
    result
}

async fn install(app: &AppHandle) -> Res<()> {
    use tokio::io::AsyncWriteExt;
    let client = crate::deploy::http();
    let dest = std::env::temp_dir().join("AniBlox-RobloxStudioInstaller.exe");
    let mut last = String::new();
    let mut ok = false;
    for url in ["https://setup.rbxcdn.com/RobloxStudioInstaller.exe", "https://www.roblox.com/download/studio"] {
        emit_install(app, "download", 0, 0, None);
        let attempt: Res<()> = async {
            let mut resp = client.get(url).send().await.ctx("Загрузка")?;
            if !resp.status().is_success() {
                return Err(format!("код {}", resp.status().as_u16()));
            }
            let total = resp.content_length().unwrap_or(0);
            let mut file = tokio::fs::File::create(&dest).await.ctx("Запись")?;
            let (mut done, mut head) = (0u64, Vec::new());
            while let Some(chunk) = tokio::time::timeout(std::time::Duration::from_secs(20), resp.chunk()).await.map_err(|_| "загрузка зависла".to_string())?.ctx("Загрузка")? {
                if head.len() < 2 {
                    head.extend_from_slice(&chunk[..chunk.len().min(2)]);
                }
                file.write_all(&chunk).await.ctx("Запись")?;
                done += chunk.len() as u64;
                emit_install(app, "download", done, total, None);
            }
            file.flush().await.ctx("Запись")?;
            // a real Windows program starts with "MZ" (not a web page)
            if !head.starts_with(b"MZ") {
                return Err("пришёл не установщик".into());
            }
            Ok(())
        }
        .await;
        match attempt {
            Ok(()) => {
                ok = true;
                break;
            }
            Err(e) => last = e,
        }
    }
    if !ok {
        return Err(format!("Не удалось скачать установщик Studio: {last}"));
    }

    emit_install(app, "install", 0, 0, None);
    let mut child = std::process::Command::new(&dest).spawn().ctx("Не удалось запустить установщик Studio")?;
    // Roblox's installer shows its own window; Studio is ready once its exe is on disk
    let started = now();
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if studio_exe().is_some() {
            break;
        }
        if let Ok(Some(_)) = child.try_wait() {
            // the installer is gone; give the files a moment, then decide
            tokio::time::sleep(Duration::from_secs(3)).await;
            if studio_exe().is_some() {
                break;
            }
            return Err("Установка Studio не завершилась".into());
        }
        if now() - started > 30 * 60 {
            return Err("Установка Studio идёт слишком долго".into());
        }
    }
    let _ = std::fs::remove_file(&dest);
    emit_install(app, "done", 1, 1, None);
    Ok(())
}

// ───────────────────────────── opening things in Studio ─────────────────────────────

fn spawn_studio(args: &[String]) -> Res<()> {
    let exe = studio_exe().ok_or("Roblox Studio не установлена")?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.args(args);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    let child = cmd.spawn().ctx("Не удалось запустить Studio")?;
    crate::procs::allow_foreground(child.id());
    Ok(())
}

fn remember(r: Recent) {
    let _ = change(|s| {
        s.recent.retain(|x| !(x.kind == r.kind && x.place_id == r.place_id && x.path == r.path));
        s.recent.insert(0, r);
        s.recent.truncate(30);
    });
}

/// Opens Studio: a published place, a local file, or just Studio.
#[tauri::command]
pub fn studio_open(place_id: Option<u64>, universe_id: Option<u64>, name: Option<String>, icon: Option<String>, path: Option<String>) -> Res<()> {
    if let Some(path) = path.filter(|p| !p.trim().is_empty()) {
        let p = PathBuf::from(&path);
        if !p.exists() {
            return Err("Файл не найден".into());
        }
        if !is_place_file(&p) {
            return Err("Studio открывает только файлы .rbxl и .rbxlx".into());
        }
        spawn_studio(&["--task".into(), "EditFile".into(), "--localPlaceFile".into(), path.clone()])?;
        let name = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        remember(Recent { kind: "file".into(), name, path, last: now(), ..Default::default() });
        return Ok(());
    }
    if let (Some(place), Some(universe)) = (place_id.filter(|p| *p > 0), universe_id.filter(|u| *u > 0)) {
        spawn_studio(&[
            "--task".into(),
            "EditPlace".into(),
            "--placeId".into(),
            place.to_string(),
            "--universeId".into(),
            universe.to_string(),
        ])?;
        remember(Recent {
            kind: "place".into(),
            place_id: place,
            universe_id: universe,
            name: name.unwrap_or_default(),
            icon: icon.unwrap_or_default(),
            last: now(),
            ..Default::default()
        });
        return Ok(());
    }
    spawn_studio(&[])
}

/// The last thing opened from AniBlox, opened again (tray and hotkey).
pub fn open_last() -> Res<String> {
    let last = load().recent.into_iter().next().ok_or("Ещё ничего не открывалось в Studio")?;
    if last.kind == "file" {
        studio_open(None, None, None, None, Some(last.path.clone()))?;
    } else {
        studio_open(Some(last.place_id), Some(last.universe_id), Some(last.name.clone()), Some(last.icon.clone()), None)?;
    }
    Ok(last.name)
}

pub fn last_name() -> Option<String> {
    load().recent.into_iter().next().map(|r| r.name)
}

#[tauri::command]
pub fn studio_recent() -> Vec<Recent> {
    load().recent
}

#[tauri::command]
pub fn studio_forget(kind: String, place_id: u64, path: String) -> Res<Vec<Recent>> {
    Ok(change(|s| s.recent.retain(|r| !(r.kind == kind && r.place_id == place_id && r.path == path)))?.recent)
}

// ───────────────────────────── the player's games ─────────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub universe_id: u64,
    pub place_id: u64,
    pub name: String,
    pub icon: String,
    /// group name, "" = the player's own game
    pub group: String,
    pub group_id: u64,
    pub public: bool,
    /// ISO date of the last change
    pub updated: String,
}

fn projects_from(v: &serde_json::Value, group: &str, group_id: u64) -> Vec<Project> {
    v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|u| !u["isArchived"].as_bool().unwrap_or(false))
        .map(|u| Project {
            universe_id: u["id"].as_u64().unwrap_or(0),
            place_id: u["rootPlaceId"].as_u64().unwrap_or(0),
            name: u["name"].as_str().unwrap_or("").into(),
            icon: String::new(),
            group: group.into(),
            group_id,
            public: u["privacyType"].as_str() == Some("Public") || u["isActive"].as_bool().unwrap_or(false),
            updated: u["updated"].as_str().unwrap_or("").into(),
        })
        .filter(|p| p.universe_id > 0 && p.place_id > 0)
        .collect()
}

/// The signed-in player's games and the games of groups they can manage.
#[tauri::command]
pub async fn studio_games() -> Res<Vec<Project>> {
    if !crate::auth::is_signed_in() {
        return Err("Для списка своих игр нужен вход в аккаунт Roblox".into());
    }
    let mine = crate::auth::get_json("https://develop.roblox.com/v1/user/universes?limit=50&sortOrder=Desc").await?;
    let mut out = projects_from(&mine, "", 0);
    if let Ok(groups) = crate::auth::get_json("https://develop.roblox.com/v1/user/groups/canmanagegamesoritems").await {
        let list = groups["data"].as_array().cloned().unwrap_or_default();
        for g in list.into_iter().take(12) {
            let (id, name) = (g["id"].as_u64().unwrap_or(0), g["name"].as_str().unwrap_or("").to_string());
            if id == 0 {
                continue;
            }
            if let Ok(v) = crate::auth::get_json(&format!("https://develop.roblox.com/v1/groups/{id}/universes?limit=50&sortOrder=Desc")).await {
                out.extend(projects_from(&v, &name, id));
            }
        }
    }
    // icons, 50 at a time
    for chunk in out.chunks_mut(50) {
        let ids = chunk.iter().map(|p| p.universe_id.to_string()).collect::<Vec<_>>().join(",");
        let url = format!("https://thumbnails.roblox.com/v1/games/icons?universeIds={ids}&size=150x150&format=Png&isCircular=false");
        if let Ok(icons) = crate::auth::get_json(&url).await {
            for i in icons["data"].as_array().cloned().unwrap_or_default() {
                let (id, url) = (i["targetId"].as_u64().unwrap_or(0), i["imageUrl"].as_str().unwrap_or(""));
                if let Some(p) = chunk.iter_mut().find(|p| p.universe_id == id) {
                    p.icon = url.into();
                }
            }
        }
    }
    Ok(out)
}

/// Groups the player can upload assets for (for the upload target picker).
#[tauri::command]
pub async fn studio_groups() -> Res<Vec<(u64, String)>> {
    let v = crate::auth::get_json("https://develop.roblox.com/v1/user/groups/canmanagegamesoritems").await?;
    Ok(v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|g| Some((g["id"].as_u64()?, g["name"].as_str()?.to_string())))
        .collect())
}

// ───────────────────────────── local files, auto-saves, backups ─────────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalFile {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified: u64,
    pub exists: bool,
    pub pinned: bool,
    pub backups: usize,
}

fn local_file(path: &str, pinned: bool) -> LocalFile {
    let p = PathBuf::from(path);
    let meta = std::fs::metadata(&p).ok();
    LocalFile {
        path: path.into(),
        name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
        modified: mtime(&p),
        exists: meta.is_some(),
        pinned,
        backups: backup_list(path).len(),
    }
}

/// Pinned files first, then local files opened recently.
#[tauri::command]
pub fn studio_files() -> Vec<LocalFile> {
    let s = load();
    let mut out: Vec<LocalFile> = s.pinned.iter().map(|p| local_file(p, true)).collect();
    for r in s.recent.iter().filter(|r| r.kind == "file") {
        if !out.iter().any(|f| f.path.eq_ignore_ascii_case(&r.path)) {
            out.push(local_file(&r.path, false));
        }
    }
    out
}

#[tauri::command]
pub fn studio_pin(path: String, on: bool) -> Res<Vec<LocalFile>> {
    if on && !is_place_file(Path::new(&path)) {
        return Err("Подходят только файлы .rbxl и .rbxlx".into());
    }
    change(|s| {
        s.pinned.retain(|p| !p.eq_ignore_ascii_case(&path));
        if on {
            s.pinned.insert(0, path.clone());
        }
    })?;
    Ok(studio_files())
}

fn documents() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("Documents"))
}

/// Where Studio writes auto-saves: the current folder and the one older versions used.
fn autosave_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![local_appdata().join("Roblox").join("RobloxStudio").join("AutoSaves")];
    if let Some(d) = documents() {
        dirs.push(d.join("ROBLOX").join("AutoSaves"));
    }
    dirs
}

/// Studio's auto-saves, newest first: what is left after a crash.
#[tauri::command]
pub fn studio_autosaves() -> Vec<LocalFile> {
    let mut out = Vec::new();
    for dir in autosave_dirs() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_file() && is_place_file(&p) {
                let mut f = local_file(&p.to_string_lossy(), false);
                f.backups = 0;
                out.push(f);
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out
}

/// Copies a file somewhere the player chose (an auto-save rescued as a normal file).
#[tauri::command]
pub fn studio_save_copy(from: String, to: String) -> Res<()> {
    let (from, to) = (PathBuf::from(from), PathBuf::from(to));
    if !is_place_file(&from) || !is_place_file(&to) {
        return Err("Подходят только файлы .rbxl и .rbxlx".into());
    }
    std::fs::copy(&from, &to).ctx("Не удалось сохранить копию")?;
    Ok(())
}

fn backups_root() -> PathBuf {
    data_dir().join("StudioBackups")
}

/// Folder with the backups of one file: its name plus a short hash of the full path.
fn backup_dir(path: &str) -> PathBuf {
    use md5::{Digest, Md5};
    let p = Path::new(path);
    let stem: String = p
        .file_stem()
        .map(|s| s.to_string_lossy().chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c == ' ').take(40).collect())
        .unwrap_or_default();
    let hash = hex::encode(Md5::digest(path.to_lowercase().as_bytes()));
    backups_root().join(format!("{} {}", stem.trim(), &hash[..8]))
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupItem {
    pub file: String,
    /// unix seconds the backup was taken
    pub at: u64,
    pub size: u64,
}

fn backup_list(path: &str) -> Vec<BackupItem> {
    let dir = backup_dir(path);
    let mut out: Vec<BackupItem> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let p = e.path();
                    let at = p.file_stem()?.to_string_lossy().parse::<u64>().ok()?;
                    is_place_file(&p).then(|| BackupItem { file: p.to_string_lossy().into_owned(), at, size: std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0) })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out
}

fn take_backup(path: &str, keep: u32) -> Res<()> {
    let src = PathBuf::from(path);
    if !src.exists() {
        return Err("Файл не найден".into());
    }
    let dir = backup_dir(path);
    std::fs::create_dir_all(&dir).ctx("Папка копий")?;
    let mut at = now();
    while dir.join(format!("{at}.{}", ext_of(&src))).exists() {
        at += 1;
    }
    std::fs::copy(&src, dir.join(format!("{at}.{}", ext_of(&src)))).ctx("Не удалось сделать копию")?;
    let _ = std::fs::write(dir.join("source.txt"), format!("{}\n{}", path, mtime(&src)));
    for old in backup_list(path).into_iter().skip(keep.max(1) as usize) {
        let _ = std::fs::remove_file(old.file);
    }
    Ok(())
}

/// The source file's modification time at the last backup.
fn backed_up_mtime(path: &str) -> u64 {
    std::fs::read_to_string(backup_dir(path).join("source.txt"))
        .ok()
        .and_then(|t| t.lines().nth(1).and_then(|l| l.trim().parse().ok()))
        .unwrap_or(0)
}

/// One pass of the timed backups: pinned files changed since their last copy, and old enough.
fn backup_tick() {
    let s = load();
    if !s.backup.enabled {
        return;
    }
    for path in &s.pinned {
        let m = mtime(Path::new(path));
        if m == 0 || m <= backed_up_mtime(path) {
            continue;
        }
        let newest = backup_list(path).first().map(|b| b.at).unwrap_or(0);
        if now().saturating_sub(newest) < s.backup.every_min.max(1) as u64 * 60 {
            continue;
        }
        if let Err(e) = take_backup(path, s.backup.keep) {
            crate::util::log(format!("Studio backup {path}: {e}"));
        }
    }
}

#[tauri::command]
pub fn studio_backups(path: String) -> Vec<BackupItem> {
    backup_list(&path)
}

#[tauri::command]
pub async fn studio_backup_now(path: String) -> Res<Vec<BackupItem>> {
    let keep = load().backup.keep;
    let p = path.clone();
    tauri::async_runtime::spawn_blocking(move || take_backup(&p, keep)).await.ctx("Копия")??;
    Ok(backup_list(&path))
}

/// Puts a backup back in place of the file; the current file is backed up first.
#[tauri::command]
pub async fn studio_restore(path: String, file: String) -> Res<Vec<BackupItem>> {
    let backup = PathBuf::from(&file);
    // only one of this file's own backups
    if backup.parent() != Some(backup_dir(&path).as_path()) || !backup.exists() {
        return Err("Копия не найдена".into());
    }
    let keep = load().backup.keep.max(1) + 1;
    let p = path.clone();
    tauri::async_runtime::spawn_blocking(move || -> Res<()> {
        if Path::new(&p).exists() {
            take_backup(&p, keep)?;
        }
        std::fs::copy(&backup, &p).ctx("Не удалось вернуть копию (файл открыт в Studio?)")?;
        Ok(())
    })
    .await
    .ctx("Копия")??;
    Ok(backup_list(&path))
}

// ───────────────────────────── plugins ─────────────────────────────

fn plugins_dir() -> PathBuf {
    local_appdata().join("Roblox").join("Plugins")
}

/// Plugins that are switched off wait here; Studio doesn't look in this folder.
fn plugins_off_dir() -> PathBuf {
    data_dir().join("PluginsOff")
}

fn is_plugin_file(p: &Path) -> bool {
    matches!(ext_of(p).as_str(), "rbxm" | "rbxmx" | "lua" | "luau")
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub name: String,
    pub on: bool,
    pub size: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PluginsView {
    pub folder: String,
    pub list: Vec<Plugin>,
    pub profiles: BTreeMap<String, Vec<String>>,
    pub active: String,
}

fn plugin_files(dir: &Path) -> Vec<(String, u64)> {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_file() && is_plugin_file(&e.path()))
                .map(|e| (e.file_name().to_string_lossy().into_owned(), e.metadata().map(|m| m.len()).unwrap_or(0)))
                .collect()
        })
        .unwrap_or_default()
}

fn plugins_view() -> PluginsView {
    let mut list: Vec<Plugin> = plugin_files(&plugins_dir()).into_iter().map(|(name, size)| Plugin { name, on: true, size }).collect();
    for (name, size) in plugin_files(&plugins_off_dir()) {
        if !list.iter().any(|p| p.name.eq_ignore_ascii_case(&name)) {
            list.push(Plugin { name, on: false, size });
        }
    }
    list.sort_by_key(|p| p.name.to_lowercase());
    let s = load();
    PluginsView { folder: plugins_dir().to_string_lossy().into_owned(), list, profiles: s.plugin_profiles, active: s.active_profile }
}

#[tauri::command]
pub fn studio_plugins() -> PluginsView {
    plugins_view()
}

fn move_file(from: &Path, to: &Path) -> Res<()> {
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).ctx("Папка плагинов")?;
    }
    if std::fs::rename(from, to).is_err() {
        std::fs::copy(from, to).ctx("Не удалось переместить плагин")?;
        std::fs::remove_file(from).ctx("Не удалось переместить плагин")?;
    }
    Ok(())
}

fn set_plugin(name: &str, on: bool) -> Res<()> {
    if !plain_name(name) {
        return Err("Странное имя плагина".into());
    }
    let (from, to) = if on { (plugins_off_dir(), plugins_dir()) } else { (plugins_dir(), plugins_off_dir()) };
    let src = from.join(name);
    if src.exists() {
        move_file(&src, &to.join(name))?;
    }
    Ok(())
}

#[tauri::command]
pub fn studio_plugin_set(name: String, on: bool) -> Res<PluginsView> {
    set_plugin(&name, on)?;
    Ok(plugins_view())
}

#[tauri::command]
pub fn studio_plugin_remove(name: String) -> Res<PluginsView> {
    if !plain_name(&name) {
        return Err("Странное имя плагина".into());
    }
    for dir in [plugins_dir(), plugins_off_dir()] {
        let p = dir.join(&name);
        if p.exists() {
            std::fs::remove_file(&p).ctx("Не удалось удалить плагин")?;
        }
    }
    change(|s| {
        for list in s.plugin_profiles.values_mut() {
            list.retain(|n| n != &name);
        }
    })?;
    Ok(plugins_view())
}

/// Copies plugin files the player picked into Studio's plugin folder.
#[tauri::command]
pub fn studio_plugin_add(paths: Vec<String>) -> Res<PluginsView> {
    let dir = plugins_dir();
    std::fs::create_dir_all(&dir).ctx("Папка плагинов")?;
    let mut skipped = Vec::new();
    for path in paths {
        let p = PathBuf::from(&path);
        let Some(name) = p.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
        if !p.is_file() || !is_plugin_file(&p) {
            skipped.push(name);
            continue;
        }
        let _ = std::fs::remove_file(plugins_off_dir().join(&name));
        std::fs::copy(&p, dir.join(&name)).ctx("Не удалось добавить плагин")?;
    }
    if !skipped.is_empty() {
        return Err(format!("Это не плагины (нужны .rbxm, .rbxmx, .lua): {}", skipped.join(", ")));
    }
    Ok(plugins_view())
}

fn valid_profile(name: &str) -> Res<String> {
    let n: String = name.trim().chars().take(32).collect();
    if n.is_empty() {
        return Err("Дай профилю имя".into());
    }
    Ok(n)
}

/// Saves the plugins that are on right now as a profile.
#[tauri::command]
pub fn studio_profile_save(name: String) -> Res<PluginsView> {
    let name = valid_profile(&name)?;
    let on: Vec<String> = plugins_view().list.into_iter().filter(|p| p.on).map(|p| p.name).collect();
    change(|s| {
        s.plugin_profiles.insert(name.clone(), on);
        s.active_profile = name.clone();
    })?;
    Ok(plugins_view())
}

/// Switches plugins on and off to match a profile (Studio picks it up on its next start).
#[tauri::command]
pub fn studio_profile_apply(name: String) -> Res<PluginsView> {
    let s = load();
    let wanted = s.plugin_profiles.get(&name).cloned().ok_or("Профиль не найден")?;
    for p in plugins_view().list {
        let on = wanted.iter().any(|w| w.eq_ignore_ascii_case(&p.name));
        if on != p.on {
            set_plugin(&p.name, on)?;
        }
    }
    change(|s| s.active_profile = name.clone())?;
    Ok(plugins_view())
}

#[tauri::command]
pub fn studio_profile_delete(name: String) -> Res<PluginsView> {
    change(|s| {
        s.plugin_profiles.remove(&name);
        if s.active_profile == name {
            s.active_profile.clear();
        }
    })?;
    Ok(plugins_view())
}

// ───────────────────────────── what Studio has open ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudioEntry {
    pub name: String,
    pub start: u64,
    pub end: u64,
}

const HISTORY_MAX: usize = 500;

fn history_path() -> PathBuf {
    data_dir().join("studio_history.json")
}

#[tauri::command]
pub fn studio_history() -> Vec<StudioEntry> {
    read_json(&history_path()).unwrap_or_default()
}

#[tauri::command]
pub fn studio_clear_history() -> Res<()> {
    write_json(&history_path(), &Vec::<StudioEntry>::new())
}

/// "My Game - Roblox Studio" → "My Game"; Studio's start page → "".
pub fn project_from_title(title: &str) -> Option<String> {
    let t = title.trim();
    if !t.contains("Roblox Studio") {
        return None;
    }
    let name = t.rsplit_once(" - Roblox Studio").map(|(n, _)| n).unwrap_or("");
    Some(name.trim().trim_matches('*').trim().to_string())
}

fn current_project() -> Option<String> {
    let mut best: Option<String> = None;
    for pid in crate::procs::pids_of(STUDIO_EXE) {
        for title in crate::procs::window_titles(pid) {
            if let Some(name) = project_from_title(&title) {
                if !name.is_empty() {
                    return Some(name);
                }
                best.get_or_insert(name);
            }
        }
    }
    best
}

fn finish(prev: &StudioSession) {
    // a minute at least: quick peeks don't count
    if prev.name.is_empty() || now().saturating_sub(prev.since) < 60 {
        return;
    }
    let mut h = studio_history();
    h.insert(0, StudioEntry { name: prev.name.clone(), start: prev.since, end: now() });
    h.truncate(HISTORY_MAX);
    let _ = write_json(&history_path(), &h);
}

/// Discord status while Studio is open (used when no game is being played).
pub fn presence(ru: bool) -> Option<crate::discord::Presence> {
    let s = session()?;
    if !load().discord {
        return None;
    }
    let details = if s.name.is_empty() {
        "Roblox Studio".to_string()
    } else if ru {
        format!("Разрабатывает: {}", s.name)
    } else {
        format!("Developing {}", s.name)
    };
    Some(crate::discord::Presence {
        details,
        state: if s.name.is_empty() { String::new() } else { "Roblox Studio".into() },
        start: Some(s.since as i64),
        large_image: String::new(),
        large_text: "Roblox Studio".into(),
        button: None,
    })
}

/// Watches Studio's windows (every 4 s) and runs the timed backups (every minute).
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut tick = 0u32;
        loop {
            let open = current_project();
            let prev = session();
            let changed = match (&prev, &open) {
                (None, None) => false,
                (Some(p), Some(n)) => &p.name != n,
                _ => true,
            };
            if changed {
                if let Some(p) = &prev {
                    finish(p);
                }
                let next = open.map(|name| StudioSession { name, since: now() });
                if let Ok(mut s) = SESSION.lock() {
                    *s = next.clone();
                }
                let _ = app.emit("studio", studio_status());
                let snap = app.state::<crate::activity::ActivityHub>().session();
                crate::activity::push_discord(&app, &snap);
                crate::tray::refresh(&app);
                if prev.as_ref().map(|p| !p.name.is_empty()).unwrap_or(false) {
                    let _ = app.emit("studio:history", ());
                }
            }
            if tick % 15 == 0 {
                backup_tick();
            }
            tick = tick.wrapping_add(1);
            std::thread::sleep(Duration::from_secs(4));
        }
    });
}

// ───────────────────────────── settings of the mode ─────────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    pub discord: bool,
    pub has_key: bool,
    pub upload_group: u64,
    pub backup: BackupSettings,
}

#[tauri::command]
pub fn studio_prefs() -> Prefs {
    let s = load();
    Prefs { discord: s.discord, has_key: !s.key.is_empty(), upload_group: s.upload_group, backup: s.backup }
}

#[tauri::command]
pub fn studio_set_prefs(app: AppHandle, discord: Option<bool>, backup: Option<BackupSettings>, upload_group: Option<u64>) -> Res<Prefs> {
    change(|s| {
        if let Some(d) = discord {
            s.discord = d;
        }
        if let Some(b) = backup {
            s.backup = BackupSettings { enabled: b.enabled, every_min: b.every_min.clamp(1, 240), keep: b.keep.clamp(1, 200) };
        }
        if let Some(g) = upload_group {
            s.upload_group = g;
        }
    })?;
    if discord.is_some() {
        let snap = app.state::<crate::activity::ActivityHub>().session();
        crate::activity::push_discord(&app, &snap);
    }
    Ok(studio_prefs())
}

/// Saves (or with an empty string forgets) the Open Cloud key. Stored encrypted for this
/// Windows user and sent only to apis.roblox.com.
#[tauri::command]
pub fn studio_set_key(key: String) -> Res<Prefs> {
    use base64::Engine;
    let key = key.trim().to_string();
    let stored = if key.is_empty() {
        String::new()
    } else {
        let enc = crate::auth::dpapi::protect(key.as_bytes()).ok_or("Не удалось сохранить ключ")?;
        base64::engine::general_purpose::STANDARD.encode(enc)
    };
    change(|s| s.key = stored)?;
    Ok(studio_prefs())
}

fn api_key() -> Option<String> {
    use base64::Engine;
    let raw = base64::engine::general_purpose::STANDARD.decode(load().key).ok()?;
    let plain = crate::auth::dpapi::unprotect(&raw)?;
    String::from_utf8(plain).ok().filter(|k| !k.is_empty())
}

// ───────────────────────────── uploading assets ─────────────────────────────

/// Open Cloud asset type and content type by file extension.
pub fn asset_kind(ext: &str) -> Option<(&'static str, &'static str)> {
    Some(match ext {
        "png" => ("Image", "image/png"),
        "jpg" | "jpeg" => ("Image", "image/jpeg"),
        "bmp" => ("Image", "image/bmp"),
        "tga" => ("Image", "image/tga"),
        "mp3" => ("Audio", "audio/mpeg"),
        "ogg" => ("Audio", "audio/ogg"),
        "wav" => ("Audio", "audio/wav"),
        "flac" => ("Audio", "audio/flac"),
        "fbx" => ("Model", "model/fbx"),
        "gltf" => ("Model", "model/gltf+json"),
        "glb" => ("Model", "model/gltf-binary"),
        "rbxm" | "rbxmx" => ("Model", "model/x-rbxm"),
        "mp4" => ("Video", "video/mp4"),
        "mov" => ("Video", "video/mov"),
        _ => return None,
    })
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Uploaded {
    pub asset_id: String,
    /// Image | Audio | Model | Video
    pub kind: String,
    pub name: String,
}

/// Uploads a file as a new asset with the player's Open Cloud key and waits for its id.
#[tauri::command]
pub async fn studio_upload(path: String) -> Res<Uploaded> {
    let key = api_key().ok_or("Сначала нужен ключ Open Cloud")?;
    let p = PathBuf::from(&path);
    let (kind, mime) = asset_kind(&ext_of(&p)).ok_or("Такой файл Roblox не принимает")?;
    let bytes = tokio::fs::read(&p).await.ctx("Не удалось прочитать файл")?;
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("Файл больше 20 МБ — Roblox такие не принимает".into());
    }
    let name: String = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Asset".into()).chars().take(50).collect();
    let group = load().upload_group;
    let creator = if group > 0 {
        serde_json::json!({ "groupId": group.to_string() })
    } else {
        let me = crate::auth::account().ok_or("Нужен вход в аккаунт Roblox: ассет загружается на него")?;
        serde_json::json!({ "userId": me.id.to_string() })
    };
    let request = serde_json::json!({
        "assetType": kind,
        "displayName": name,
        "description": "Uploaded with AniBlox",
        "creationContext": { "creator": creator },
    });
    let file_name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let part = reqwest::multipart::Part::bytes(bytes).file_name(file_name).mime_str(mime).ctx("Файл")?;
    let form = reqwest::multipart::Form::new().text("request", request.to_string()).part("fileContent", part);
    let client = crate::deploy::http();
    let resp = client
        .post("https://apis.roblox.com/assets/v1/assets")
        .header("x-api-key", &key)
        .multipart(form)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .ctx("Загрузка ассета")?;
    let status = resp.status().as_u16();
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    if status == 401 || status == 403 {
        return Err("Ключ не подходит: проверьте, что у него есть доступ assets (чтение и запись) и текущий IP разрешён".into());
    }
    if !(200..300).contains(&status) {
        let msg = body["message"].as_str().unwrap_or("");
        return Err(format!("Roblox не принял файл (код {status}) {msg}").trim().to_string());
    }
    let op = body["operationId"]
        .as_str()
        .map(String::from)
        .or_else(|| body["path"].as_str().and_then(|p| p.rsplit('/').next()).map(String::from))
        .ok_or("Roblox не вернул номер загрузки")?;
    let mut result = if body["done"].as_bool().unwrap_or(false) { Some(body.clone()) } else { None };
    for _ in 0..40 {
        if result.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let r = client
            .get(format!("https://apis.roblox.com/assets/v1/operations/{op}"))
            .header("x-api-key", &key)
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .ctx("Проверка загрузки")?;
        let v: serde_json::Value = r.json().await.unwrap_or_default();
        if v["done"].as_bool().unwrap_or(false) {
            result = Some(v);
        }
    }
    let v = result.ok_or("Roblox слишком долго обрабатывает файл — загляни в Creator Hub позже")?;
    if let Some(msg) = v["error"]["message"].as_str() {
        return Err(format!("Roblox отклонил файл: {msg}"));
    }
    let id = v["response"]["assetId"]
        .as_str()
        .map(String::from)
        .or_else(|| v["response"]["assetId"].as_u64().map(|n| n.to_string()))
        .ok_or("Roblox не вернул номер ассета")?;
    let _ = crate::shell::copy_text(&format!("rbxassetid://{id}"));
    Ok(Uploaded { asset_id: id, kind: kind.into(), name })
}

// ───────────────────────────── Rojo ─────────────────────────────

struct Rojo {
    child: std::process::Child,
    folder: String,
    port: u16,
}

static ROJO: Mutex<Option<Rojo>> = Mutex::new(None);

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RojoState {
    /// rojo.exe was found
    pub found: bool,
    pub running: bool,
    pub folder: String,
    pub port: u16,
    pub folders: Vec<String>,
}

fn find_rojo() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let exe = dir.join("rojo.exe");
            if exe.exists() {
                return Some(exe);
            }
        }
    }
    let home = PathBuf::from(std::env::var_os("USERPROFILE")?);
    [".rokit", ".aftman", ".foreman"].iter().map(|d| home.join(d).join("bin").join("rojo.exe")).find(|p| p.exists())
}

fn rojo_state() -> RojoState {
    let mut guard = ROJO.lock().ok();
    let mut st = RojoState { found: find_rojo().is_some(), folders: load().rojo_folders, ..Default::default() };
    if let Some(g) = guard.as_mut() {
        let alive = g.as_mut().map(|r| matches!(r.child.try_wait(), Ok(None))).unwrap_or(false);
        if !alive {
            **g = None;
        }
        if let Some(r) = g.as_ref() {
            st.running = true;
            st.folder = r.folder.clone();
            st.port = r.port;
        }
    }
    st
}

#[tauri::command]
pub fn studio_rojo_state() -> RojoState {
    rojo_state()
}

/// Starts `rojo serve` in a project folder (one at a time).
#[tauri::command]
pub fn studio_rojo_start(folder: String) -> Res<RojoState> {
    let exe = find_rojo().ok_or("Rojo не найден. Установите его (например, через Rokit) и повторите")?;
    let dir = PathBuf::from(&folder);
    let has_project = std::fs::read_dir(&dir)
        .map(|rd| rd.flatten().any(|e| e.file_name().to_string_lossy().ends_with(".project.json")))
        .unwrap_or(false);
    if !has_project {
        return Err("В этой папке нет файла *.project.json — это не проект Rojo".into());
    }
    studio_rojo_stop();
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("serve").current_dir(&dir).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let mut child = cmd.spawn().ctx("Не удалось запустить Rojo")?;
    // Rojo prints "Port: 34872" once it listens; read it, or assume the default
    let mut port = 34872u16;
    if let Some(out) = child.stdout.take() {
        use std::io::BufRead;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut sent = false;
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                if !sent {
                    if let Some(p) = line.split("Port:").nth(1).and_then(|p| p.trim().parse::<u16>().ok()) {
                        let _ = tx.send(p);
                        sent = true;
                    }
                }
                // keep draining so Rojo never blocks on a full pipe
            }
        });
        if let Ok(p) = rx.recv_timeout(Duration::from_secs(5)) {
            port = p;
        }
    }
    if let Ok(Some(status)) = child.try_wait() {
        return Err(format!("Rojo сразу закрылся ({status}). Проверьте проект"));
    }
    if let Ok(mut g) = ROJO.lock() {
        *g = Some(Rojo { child, folder: folder.clone(), port });
    }
    change(|s| {
        s.rojo_folders.retain(|f| !f.eq_ignore_ascii_case(&folder));
        s.rojo_folders.insert(0, folder.clone());
        s.rojo_folders.truncate(8);
    })?;
    Ok(rojo_state())
}

#[tauri::command]
pub fn studio_rojo_stop() -> RojoState {
    if let Ok(mut g) = ROJO.lock() {
        if let Some(mut r) = g.take() {
            let _ = r.child.kill();
            let _ = r.child.wait();
        }
    }
    rojo_state()
}

/// Called when AniBlox quits: Rojo shouldn't keep running without it.
pub fn shutdown() {
    let _ = studio_rojo_stop();
}

// ───────────────────────────── folders ─────────────────────────────

#[tauri::command]
pub fn studio_open_folder(app: AppHandle, which: String, path: Option<String>) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    let dir = match which.as_str() {
        "plugins" => plugins_dir(),
        "autosaves" => autosave_dirs().into_iter().find(|d| d.exists()).unwrap_or_else(|| autosave_dirs()[0].clone()),
        "backups" => path.map(|p| backup_dir(&p)).unwrap_or_else(backups_root),
        "file" => {
            let p = PathBuf::from(path.unwrap_or_default());
            return app.opener().reveal_item_in_dir(p).ctx("Не удалось открыть папку");
        }
        _ => return Err("Неизвестная папка".into()),
    };
    std::fs::create_dir_all(&dir).ctx("Не удалось открыть папку")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).ctx("Не удалось открыть папку")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles() {
        assert_eq!(project_from_title("Obby World - Roblox Studio"), Some("Obby World".into()));
        assert_eq!(project_from_title("*Obby World - Roblox Studio"), Some("Obby World".into()));
        assert_eq!(project_from_title("A - B - Roblox Studio"), Some("A - B".into()));
        assert_eq!(project_from_title("Roblox Studio"), Some(String::new()));
        assert_eq!(project_from_title("Notepad"), None);
    }

    #[test]
    fn kinds() {
        assert_eq!(asset_kind("png"), Some(("Image", "image/png")));
        assert_eq!(asset_kind("ogg").map(|k| k.0), Some("Audio"));
        assert_eq!(asset_kind("rbxm").map(|k| k.0), Some("Model"));
        assert_eq!(asset_kind("exe"), None);
    }

    #[test]
    fn names() {
        assert!(plain_name("MyPlugin.rbxm"));
        assert!(!plain_name("../x.rbxm"));
        assert!(!plain_name("a\\b.rbxm"));
        assert!(!plain_name("C:x"));
    }

    #[test]
    fn backups_round_trip() {
        let tmp = std::env::temp_dir().join("aniblox-studio-test");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::env::set_var("LOCALAPPDATA", &tmp);
        let place = tmp.join("Game.rbxl");
        std::fs::write(&place, b"v1").unwrap();
        let path = place.to_string_lossy().into_owned();
        take_backup(&path, 2).unwrap();
        take_backup(&path, 2).unwrap();
        take_backup(&path, 2).unwrap();
        let list = backup_list(&path);
        assert_eq!(list.len(), 2);
        assert!(list[0].at > list[1].at);
        assert!(backed_up_mtime(&path) > 0);
    }
}
