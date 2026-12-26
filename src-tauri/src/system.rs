//! Status for the home page, the Roblox folder (choosing another drive), cache cleaning.

use crate::settings::SettingsStore;
use crate::util::{copy_dir, data_dir, dir_size, local_appdata, Ctx, Res};
use crate::{deploy, procs, protocol};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    pub version: String,
    pub version_guid: String,
    pub channel: String,
    pub install_root: String,
    pub roblox_running: bool,
    /// a game window is open (Roblox only in the tray doesn't count)
    pub roblox_playing: bool,
    pub links_handled: bool,
    pub app_version: String,
    /// this is the "AniBlox Test" build
    pub test: bool,
}

#[tauri::command]
pub fn get_status(store: tauri::State<'_, SettingsStore>) -> Status {
    let s = store.get();
    let st = deploy::installed();
    Status {
        installed: deploy::installed_dir(&s).is_some(),
        version: st.version,
        version_guid: st.version_guid,
        channel: s.channel(),
        install_root: s.install_root().to_string_lossy().into_owned(),
        roblox_running: procs::roblox_running(),
        roblox_playing: procs::roblox_playing(),
        links_handled: protocol::is_registered(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        test: crate::util::TEST,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub latest: String,
    pub installed: String,
    pub up_to_date: bool,
}

#[tauri::command]
pub async fn check_update(store: tauri::State<'_, SettingsStore>) -> Res<UpdateInfo> {
    let s = store.get();
    let v = deploy::latest(&deploy::http(), &s.channel()).await?;
    let st = deploy::installed();
    Ok(UpdateInfo {
        up_to_date: st.version_guid == v.client_version_upload && deploy::installed_dir(&s).is_some(),
        latest: v.version,
        installed: st.version,
    })
}

/// Moves Roblox into `<chosen folder>\AniBlox Roblox`, e.g. to drive E:.
#[tauri::command]
pub async fn move_install_dir(store: tauri::State<'_, SettingsStore>, folder: String) -> Res<String> {
    if procs::roblox_running() {
        return Err("Сначала закройте Roblox".into());
    }
    let old = store.get().install_root();
    let picked = PathBuf::from(folder.trim());
    if !picked.is_absolute() {
        return Err("Выберите папку на диске".into());
    }
    let new = if picked.file_name().map(|n| n == "AniBlox Roblox").unwrap_or(false) { picked } else { picked.join("AniBlox Roblox") };
    if new == old {
        return Ok(new.to_string_lossy().into_owned());
    }
    if new.starts_with(&old) || old.starts_with(&new) {
        return Err("Новая папка не должна лежать внутри старой (и наоборот)".into());
    }
    let root = new.to_string_lossy().into_owned();
    let (from, to) = (old.join("Versions"), new.join("Versions"));
    let moved = tokio::task::spawn_blocking(move || -> Res<()> {
        std::fs::create_dir_all(&new).ctx("Не удалось создать папку (проверьте права на диск)")?;
        if from.exists() {
            if to.exists() {
                std::fs::remove_dir_all(&to).ctx("Папка занята")?;
            }
            // same drive: instant rename; another drive: copy, then remove the old copy
            if std::fs::rename(&from, &to).is_err() {
                copy_dir(&from, &to).ctx("Не удалось перенести Roblox")?;
                let _ = std::fs::remove_dir_all(&from);
            }
            let _ = std::fs::remove_dir(from.parent().unwrap_or(Path::new("")));
        }
        Ok(())
    })
    .await
    .ctx("Перенос")?;
    moved?;
    store.patch(serde_json::json!({ "installDir": root }))?;
    Ok(root)
}

/// What can be cleaned and how much it takes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheInfo {
    pub downloads: u64,
    pub roblox_temp: u64,
    pub logs: u64,
}

fn cache_paths() -> [(&'static str, PathBuf); 3] {
    [
        ("downloads", data_dir().join("Downloads")),
        ("robloxTemp", std::env::temp_dir().join("Roblox")),
        ("logs", local_appdata().join("Roblox").join("logs")),
    ]
}

#[tauri::command]
pub async fn cache_info() -> CacheInfo {
    tokio::task::spawn_blocking(|| {
        let [d, t, l] = cache_paths();
        CacheInfo { downloads: dir_size(&d.1), roblox_temp: dir_size(&t.1), logs: dir_size(&l.1) }
    })
    .await
    .unwrap_or(CacheInfo { downloads: 0, roblox_temp: 0, logs: 0 })
}

/// Deletes the chosen caches; returns the bytes freed. Files in use are skipped.
#[tauri::command]
pub async fn clear_cache(kinds: Vec<String>) -> Res<u64> {
    if procs::roblox_running() && kinds.iter().any(|k| k != "downloads") {
        return Err("Закройте Roblox, чтобы очистить его кэш и логи".into());
    }
    tokio::task::spawn_blocking(move || {
        let mut freed = 0;
        for (kind, path) in cache_paths() {
            if !kinds.iter().any(|k| k == kind) || !path.exists() {
                continue;
            }
            let before = dir_size(&path);
            if let Ok(rd) = std::fs::read_dir(&path) {
                for e in rd.flatten() {
                    let p = e.path();
                    let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
                }
            }
            freed += before.saturating_sub(dir_size(&path));
        }
        Ok(freed)
    })
    .await
    .ctx("Очистка")?
}

/// Opens one of AniBlox's folders in Explorer.
#[tauri::command]
pub fn open_folder(app: AppHandle, store: tauri::State<'_, SettingsStore>, which: String) -> Res<()> {
    let s = store.get();
    let path = match which.as_str() {
        "roblox" => deploy::installed_dir(&s).unwrap_or_else(|| s.install_root()),
        "data" => data_dir(),
        "logs" => local_appdata().join("Roblox").join("logs"),
        _ => return Err("Неизвестная папка".into()),
    };
    std::fs::create_dir_all(&path).ctx("Папка")?;
    app.opener().open_path(path.to_string_lossy(), None::<&str>).ctx("Не удалось открыть папку")
}

/// Weekly cleanup on start (AniBlox downloads + Roblox temp files), only with Roblox closed.
pub fn auto_clean(store: &SettingsStore) {
    let s = store.get();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if !s.auto_clean || now.saturating_sub(s.last_clean) < 7 * 24 * 3600 || procs::roblox_running() {
        return;
    }
    for (kind, path) in cache_paths() {
        if kind == "logs" {
            continue; // logs feed the activity history; they are left alone
        }
        if let Ok(rd) = std::fs::read_dir(&path) {
            for e in rd.flatten() {
                let p = e.path();
                let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
            }
        }
    }
    let _ = store.patch(serde_json::json!({ "lastClean": now }));
}

// ---------- AniBlox updates (GitHub Releases) ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    pub version: String,
    pub notes: String,
    pub url: String,
    pub page: String,
    /// a test version (0.1.7-beta): offered, but updating is optional
    pub beta: bool,
}

/// Where AniBlox releases are published (GitHub "owner/repo"; must be public).
const UPDATE_REPO: &str = "Anidius2/AniBlox";
/// The AniBlox site: it reads the releases from GitHub once for everybody and keeps them for a
/// few minutes, so players never hit GitHub's limit of 60 requests an hour.
pub const SITE: &str = "https://aniblox.pages.dev";

/// The site serves the official repo only; a fork set in settings.json talks to GitHub directly.
fn uses_site(repo: &str) -> bool {
    repo.eq_ignore_ascii_case(UPDATE_REPO)
}

/// Release notes in the app's language: a release body may carry Russian notes after a
/// `<!-- ru -->` line (the site also serves them separately as `notesRu`).
pub fn notes_in(text: &str, ru: bool) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mark = lines.iter().position(|l| {
        let l = l.trim().to_ascii_lowercase().replace(' ', "");
        l == "<!--ru-->"
    });
    match mark {
        Some(i) if ru => lines[i + 1..].join("\n").trim().to_string(),
        Some(i) => lines[..i].join("\n").trim().to_string(),
        None => text.to_string(),
    }
}

/// The site's notes: the Russian ones when the app is in Russian and they exist.
fn site_notes(v: &serde_json::Value, ru: bool) -> String {
    let ru_notes = v["notesRu"].as_str().unwrap_or("").trim();
    if ru && !ru_notes.is_empty() {
        ru_notes.to_string()
    } else {
        v["notes"].as_str().unwrap_or("").to_string()
    }
}

/// The newest release according to the site: (version, notes, [installer for this PC], page).
async fn latest_site(ru: bool) -> Res<Option<Release>> {
    let v: serde_json::Value = deploy::http()
        .get(format!("{SITE}/api/latest"))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .ctx("Нет связи с сервером обновлений")?
        .error_for_status()
        .ctx("Сервер обновлений не ответил")?
        .json()
        .await
        .ctx("Сайт AniBlox")?;
    let Some(version) = v["version"].as_str().filter(|s| !s.is_empty()) else { return Ok(None) };
    let mine = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let url = v[mine].as_str().or_else(|| v["x64"].as_str()).unwrap_or("").to_string();
    let page = v["page"].as_str().unwrap_or(SITE).to_string();
    // a newer test version, offered as optional
    if let Some(b) = v["beta"].as_object() {
        let bv = b.get("version").and_then(|x| x.as_str()).unwrap_or("").trim_start_matches('v').to_string();
        let burl = b.get(mine).or_else(|| b.get("x64")).and_then(|x| x.as_str()).unwrap_or("").to_string();
        if !bv.is_empty() && !burl.is_empty() {
            if let Ok(mut l) = SITE_BETA.lock() {
                *l = Some((bv, site_notes(&v["beta"], ru), vec![burl], page.clone()));
            }
        }
    } else if let Ok(mut l) = SITE_BETA.lock() {
        *l = None;
    }
    Ok(Some((version.trim_start_matches('v').to_string(), site_notes(&v, ru), vec![url].into_iter().filter(|u| !u.is_empty()).collect(), page)))
}

/// The test version the site named in its last answer.
static SITE_BETA: std::sync::Mutex<Option<Release>> = std::sync::Mutex::new(None);

fn repo(store: &SettingsStore) -> Option<String> {
    // a repo in settings.json still wins: handy for testing a fork, not shown in the interface
    let r = store.get().update_repo.trim().to_string();
    let r = if r.is_empty() { option_env!("ANIBLOX_REPO").unwrap_or(UPDATE_REPO).to_string() } else { r };
    let valid = r.split('/').count() == 2 && r.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c));
    valid.then_some(r)
}

/// a is a later version than b. A test version comes before its release: 0.1.6 < 0.1.7-beta < 0.1.7.
fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| {
        let s = s.trim().trim_start_matches('v');
        let (main, pre) = s.split_once('-').unwrap_or((s, ""));
        let nums = main.split('.').map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
        // no test part sorts after any test part
        (nums, pre.is_empty(), pre.to_string())
    };
    let (an, ar, ap) = p(a);
    let (bn, br, bp) = p(b);
    let len = an.len().max(bn.len());
    let pad = |mut v: Vec<u64>| {
        v.resize(len, 0);
        v
    };
    (pad(an), ar, ap) > (pad(bn), br, bp)
}

/// A version like 0.1.7-beta: a test one.
pub fn is_beta(v: &str) -> bool {
    v.contains('-')
}

/// The installer for this PC's processor: releases carry an x64 and an ARM64 one.
pub fn pick_installer(urls: &[String]) -> Option<String> {
    let mine = if cfg!(target_arch = "aarch64") { "_arm64" } else { "_x64" };
    urls.iter()
        .find(|u| u.to_lowercase().contains(mine))
        // older releases: a single installer without the processor in its name
        .or_else(|| urls.iter().find(|u| !u.to_lowercase().contains("_arm64")))
        .cloned()
}

/// The newest release if it's newer than this AniBlox; None when up to date or no repo is set.
/// GitHub's API allows 60 requests an hour per address (shared by everyone behind the same
/// provider address), so when it says "rate limit" the release is read from the website instead.
#[tauri::command]
pub async fn check_app_update(store: tauri::State<'_, SettingsStore>) -> Res<Option<AppUpdate>> {
    let Some(repo) = repo(&store) else { return Ok(None) };
    // the test build is updated by its script, not from GitHub
    if crate::util::TEST {
        return Ok(None);
    }
    // the site first; if it's down, GitHub's API, then GitHub's pages
    let ru = store.get().is_ru();
    let site = if uses_site(&repo) { latest_site(ru).await.ok().flatten() } else { None };
    let (version, notes, urls, page) = match site {
        Some(r) => r,
        None => match latest_api(&repo).await {
            Ok(Some(r)) => r,
            Ok(None) => return Ok(None),
            Err(api_err) => match latest_web(&repo).await {
                Ok(Some(r)) => r,
                Ok(None) => return Ok(None),
                Err(_) => return Err(api_err),
            },
        },
    };
    let mine = env!("CARGO_PKG_VERSION");
    // the release when it's newer; otherwise a newer test version, if the site has one
    let (version, notes, urls, page) = if !version.is_empty() && newer(&version, mine) {
        (version, notes, urls, page)
    } else {
        match SITE_BETA.lock().ok().and_then(|b| b.clone()).filter(|b| newer(&b.0, mine)) {
            Some(b) => b,
            None => return Ok(None),
        }
    };
    let mut notes = notes_in(&notes, ru);
    if is_stub(&notes) {
        if let Some(n) = changelog_file(&version, ru).await {
            notes = n;
        }
    }
    let beta = is_beta(&version);
    let u = AppUpdate { version, notes: notes.chars().take(4000).collect(), url: pick_installer(&urls).unwrap_or_default(), page, beta };
    remember_update(Some(u.clone()));
    Ok(Some(u))
}

type Release = (String, String, Vec<String>, String);

/// GitHub's own notes for a release made by the build: only a "Full Changelog" link.
fn is_stub(notes: &str) -> bool {
    let t = notes.trim();
    t.is_empty() || (t.lines().count() <= 2 && t.to_ascii_lowercase().contains("full changelog"))
}

/// The written notes of a version, as plain files on the site (served even while its functions
/// are being updated): Russian when the app is in Russian, otherwise English.
async fn changelog_file(version: &str, ru: bool) -> Option<String> {
    let v = version.trim_start_matches('v');
    for lang in if ru { ["ru", "en"] } else { ["en", "ru"] } {
        let r = deploy::http().get(format!("{SITE}/changelog/{lang}/{v}.md")).timeout(std::time::Duration::from_secs(10)).send().await.ok()?;
        if r.status().is_success() {
            let text = r.text().await.ok()?;
            // a missing file comes back as the site's own page
            if !text.trim_start().starts_with('<') && !text.trim().is_empty() {
                return Some(text.trim().to_string());
            }
        }
    }
    None
}

/// What's new in this version: the notes of its GitHub release (markdown), shown once after an update.
#[tauri::command]
pub async fn release_notes(store: tauri::State<'_, SettingsStore>, version: String) -> Res<Option<String>> {
    let Some(repo) = repo(&store) else { return Ok(None) };
    let ru = store.get().is_ru();
    let tag = format!("v{}", version.trim_start_matches('v'));
    if uses_site(&repo) {
        let site = deploy::http().get(format!("{SITE}/api/releases")).timeout(std::time::Duration::from_secs(10)).send().await;
        if let Ok(list) = site {
            if let Ok(list) = list.json::<serde_json::Value>().await {
                if let Some(arr) = list.as_array() {
                    let want = tag.trim_start_matches('v');
                    if let Some(r) = arr.iter().find(|r| r["version"].as_str() == Some(want)) {
                        return Ok(Some(site_notes(r, ru)));
                    }
                }
            }
        }
    }
    let api = deploy::http()
        .get(format!("https://api.github.com/repos/{repo}/releases/tags/{tag}"))
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await;
    if let Ok(r) = api {
        if r.status().is_success() {
            if let Ok(v) = r.json::<serde_json::Value>().await {
                let notes = v["body"].as_str().map(|b| notes_in(b, ru)).unwrap_or_default();
                if is_stub(&notes) {
                    if let Some(n) = changelog_file(&version, ru).await {
                        return Ok(Some(n));
                    }
                }
                return Ok(Some(notes).filter(|n| !n.is_empty()));
            }
        } else if r.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
    }
    // the API is limited to 60 requests an hour: the releases feed has the same notes
    let feed = deploy::http()
        .get(format!("https://github.com/{repo}/releases.atom"))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .ctx("Нет связи с сервером обновлений")?
        .text()
        .await
        .ctx("GitHub")?;
    let entry = feed.split("<entry>").skip(1).find(|e| e.contains(&format!("/releases/tag/{tag}\"")) || e.contains(&format!("/releases/tag/{tag}<")));
    let Some(entry) = entry else { return Ok(None) };
    let content = regex::Regex::new(r"(?s)<content[^>]*>(.*?)</content>").unwrap().captures(entry).map(|c| c[1].to_string()).unwrap_or_default();
    Ok(Some(notes_in(&html_to_markdown(&unescape(&content)), ru)))
}

async fn latest_api(repo: &str) -> Res<Option<Release>> {
    let resp = deploy::http()
        .get(format!("https://api.github.com/repos/{repo}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .ctx("Нет связи с сервером обновлений")?;
    // no releases published yet: nothing to update to
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let v: serde_json::Value = resp.error_for_status().ctx("Сервер обновлений не ответил")?.json().await.ctx("GitHub")?;
    let version = v["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    let urls = v["assets"]
        .as_array()
        .map(|a| a.iter().filter_map(|x| x["browser_download_url"].as_str().map(String::from)).collect::<Vec<_>>())
        .unwrap_or_default();
    let urls = update_installers(urls);
    Ok(Some((version, v["body"].as_str().unwrap_or("").into(), urls, v["html_url"].as_str().unwrap_or("").into())))
}

/// The same from github.com pages, which have no such limit: the releases feed gives the
/// newest tag and its notes, the release's asset list gives the installers.
async fn latest_web(repo: &str) -> Res<Option<Release>> {
    let get = |url: String| async move {
        deploy::http()
            .get(url)
            .timeout(std::time::Duration::from_secs(10))
            .send()
            .await
            .ctx("Нет связи с сервером обновлений")?
            .error_for_status()
            .ctx("Сервер обновлений не ответил")?
            .text()
            .await
            .ctx("GitHub")
    };
    let feed = get(format!("https://github.com/{repo}/releases.atom")).await?;
    // the first entry is the newest release
    let Some(entry) = feed.split("<entry>").nth(1) else { return Ok(None) };
    let tag = regex::Regex::new(r#"/releases/tag/([^"<]+)"#).unwrap().captures(entry).map(|c| c[1].to_string()).unwrap_or_default();
    if tag.is_empty() {
        return Ok(None);
    }
    let content = regex::Regex::new(r"(?s)<content[^>]*>(.*?)</content>").unwrap().captures(entry).map(|c| c[1].to_string()).unwrap_or_default();
    let notes = html_to_markdown(&unescape(&content));
    let assets = get(format!("https://github.com/{repo}/releases/expanded_assets/{tag}")).await.unwrap_or_default();
    let urls = regex::Regex::new(r#"href="((?:https://github\.com)?/[^"]+/releases/download/[^"]+\.exe)""#)
        .unwrap()
        .captures_iter(&assets)
        .map(|c| if c[1].starts_with('/') { format!("https://github.com{}", &c[1]) } else { c[1].to_string() })
        .collect();
    let urls = update_installers(urls);
    Ok(Some((tag.trim_start_matches('v').to_string(), notes, urls, format!("https://github.com/{repo}/releases/tag/{tag}"))))
}

/// The installers a release has for updating: `-update.exe` (the ordinary installer, from 0.1.4 on).
/// Older releases had it as `-setup.exe`; newer ones use that name for AniBlox Setup, the window
/// for people downloading it, which also installs on its own when run with /P.
fn update_installers(urls: Vec<String>) -> Vec<String> {
    let pick = |end: &str| urls.iter().filter(|u| u.to_lowercase().ends_with(end)).cloned().collect::<Vec<_>>();
    let update = pick("-update.exe");
    if update.is_empty() { pick("-setup.exe") } else { update }
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&")
}

/// The feed has the notes as HTML; the update window shows simple markdown.
fn html_to_markdown(html: &str) -> String {
    let mut s = html.to_string();
    for (from, to) in [
        (r"(?i)<h[1-2][^>]*>", "\n## "),
        (r"(?i)<h[3-6][^>]*>", "\n### "),
        (r"(?i)</h[1-6]>", "\n"),
        (r"(?i)<li[^>]*>", "\n- "),
        (r"(?i)</?(strong|b)>", "**"),
        (r"(?i)<br\s*/?>|</p>", "\n"),
        (r"(?s)<[^>]+>", ""),
    ] {
        s = regex::Regex::new(from).unwrap().replace_all(&s, to).into_owned();
    }
    let s = unescape(&s);
    let mut out: Vec<&str> = Vec::new();
    for line in s.lines().map(str::trim_end) {
        if line.trim().is_empty() && out.last().map_or(true, |l| l.trim().is_empty()) {
            continue;
        }
        out.push(line);
    }
    out.join("\n").trim().to_string()
}

/// A found update, kept for the update window and the pop-up.
static FOUND: std::sync::Mutex<Option<AppUpdate>> = std::sync::Mutex::new(None);

pub fn remember_update(u: Option<AppUpdate>) {
    if let Ok(mut f) = FOUND.lock() {
        *f = u;
    }
}

/// The update found at start (or by "check now"), if any.
#[tauri::command]
pub fn app_update_found() -> Option<AppUpdate> {
    FOUND.lock().ok().and_then(|f| f.clone())
}

/// Checks GitHub a little after start (also when AniBlox starts in the tray) and announces
/// a new version with a pop-up.
pub fn check_on_start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(6));
        let store = app.state::<SettingsStore>();
        if !store.get().auto_update {
            return;
        }
        if let Ok(Some(u)) = tauri::async_runtime::block_on(check_app_update(store)) {
            crate::notify::update_available(&app, u);
        }
    });
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    /// download | install | error
    phase: String,
    done: u64,
    total: u64,
    error: Option<String>,
}

/// Downloads the installer (reporting progress to the update window), then hands it to the
/// update window (selfupdate.rs); AniBlox closes so the installer can replace it.
#[tauri::command]
pub async fn install_app_update(app: AppHandle, url: String) -> Res<()> {
    let r = install(&app, &url).await;
    if let Err(e) = &r {
        let _ = app.emit("update:progress", UpdateProgress { phase: "error".into(), done: 0, total: 0, error: Some(e.clone()) });
        crate::util::log(format!("update: {e}"));
    }
    r
}

/// The installer: from the site, once more after a pause if the site fails (it is briefly down
/// while a new version of it goes live), then straight from GitHub Releases.
async fn fetch_installer(url: &str) -> Res<reqwest::Response> {
    let mut tries = vec![url.to_string()];
    if url.starts_with(&format!("{SITE}/download/")) {
        tries.push(url.to_string());
        if let Some(gh) = github_installer(url) {
            tries.push(gh);
        }
    }
    let mut last = String::new();
    for (i, u) in tries.iter().enumerate() {
        if i == 1 {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        }
        match deploy::http().get(u).send().await.and_then(|r| r.error_for_status()) {
            Ok(r) => return Ok(r),
            Err(e) => {
                crate::util::log(format!("update download {u}: {e}"));
                last = e.to_string();
            }
        }
    }
    Err(format!("Не удалось скачать обновление: {last}"))
}

/// `<site>/download/0.1.6/x64/update` → the same installer on GitHub Releases.
fn github_installer(url: &str) -> Option<String> {
    let parts: Vec<&str> = url.strip_prefix(&format!("{SITE}/download/"))?.split('/').collect();
    let v = parts.iter().find(|p| p.chars().next().is_some_and(|c| c.is_ascii_digit()) && p.chars().all(|c| c.is_ascii_digit() || c == '.'))?;
    let arch = if parts.contains(&"arm64") { "arm64" } else { "x64" };
    Some(format!("https://github.com/{UPDATE_REPO}/releases/download/v{v}/AniBlox_{v}_{arch}-update.exe"))
}

async fn install(app: &AppHandle, url: &str) -> Res<()> {
    let from_github = url.starts_with("https://github.com/") && url.ends_with(".exe");
    let from_site = url.starts_with(&format!("{SITE}/download/"));
    if !from_github && !from_site {
        return Err("Странная ссылка на установщик".into());
    }
    let report = |phase: &str, done: u64, total: u64| {
        let _ = app.emit("update:progress", UpdateProgress { phase: phase.into(), done, total, error: None });
    };
    let mut resp = fetch_installer(url).await?;
    let total = resp.content_length().unwrap_or(0);
    let mut bytes: Vec<u8> = Vec::with_capacity(total as usize);
    report("download", 0, total);
    let mut last = std::time::Instant::now();
    while let Some(chunk) = tokio::time::timeout(std::time::Duration::from_secs(20), resp.chunk()).await.map_err(|_| "Загрузка зависла — проверьте подключение".to_string())?.ctx("Загрузка оборвалась")? {
        bytes.extend_from_slice(&chunk);
        if last.elapsed() > std::time::Duration::from_millis(120) {
            report("download", bytes.len() as u64, total);
            last = std::time::Instant::now();
        }
    }
    report("download", bytes.len() as u64, total.max(bytes.len() as u64));
    let file = std::env::temp_dir().join("AniBlox-update.exe");
    std::fs::write(&file, &bytes).ctx("Не удалось сохранить обновление")?;
    report("install", bytes.len() as u64, bytes.len() as u64);
    // a moment for the window to show the last step
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;

    // AniBlox's own update window (a copy of AniBlox in Temp) installs it silently and starts the
    // new version; if that copy can't start, the installer runs on its own in passive mode
    let version = app_update_found().map(|u| u.version).unwrap_or_default();
    if crate::selfupdate::start(&file, &version) {
        app.exit(0);
        return Ok(());
    }
    let me = std::env::current_exe().ctx("Обновление")?;
    let script = format!("start \"\" /wait \"{}\" /P & start \"\" \"{}\"", file.display(), me.display());
    let mut cmd = std::process::Command::new("cmd");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // raw: cmd has its own quoting rules
        cmd.raw_arg(format!("/C {script}"));
        cmd.creation_flags(0x0800_0000); // no console window
    }
    #[cfg(not(windows))]
    cmd.arg(&script);
    cmd.spawn().ctx("Не удалось запустить установщик")?;
    app.exit(0);
    Ok(())
}

// ---------- custom pictures (play panel, loading window) ----------

fn image_file(kind: &str) -> Option<PathBuf> {
    let dir = crate::mods::assets_dir();
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| p.file_stem().map(|s| s == kind).unwrap_or(false))
}

// async: file work stays off the window thread
#[tauri::command]
pub async fn set_image(kind: String, path: String) -> Res<String> {
    if kind != "hero" && kind != "splash" {
        return Err("Неизвестная картинка".into());
    }
    let src = PathBuf::from(&path);
    let ext = src.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !["png", "jpg", "jpeg", "webp", "gif"].contains(&ext.as_str()) {
        return Err("Нужна картинка: png, jpg, webp или gif".into());
    }
    if std::fs::metadata(&src).ctx("Файл не найден")?.len() > 12 * 1024 * 1024 {
        return Err("Картинка больше 12 МБ".into());
    }
    if let Some(old) = image_file(&kind) {
        let _ = std::fs::remove_file(old);
    }
    let dir = crate::mods::assets_dir();
    std::fs::create_dir_all(&dir).ctx("Папка AniBlox")?;
    std::fs::copy(&src, dir.join(format!("{kind}.{ext}"))).ctx("Не удалось скопировать картинку")?;
    get_image(kind).await.map(|o| o.unwrap_or_default())
}

/// The picture as a data: URL (the windows can't read local files directly).
// async: file work stays off the window thread
#[tauri::command]
pub async fn get_image(kind: String) -> Res<Option<String>> {
    use base64::Engine;
    let Some(p) = image_file(&kind) else { return Ok(None) };
    let bytes = std::fs::read(&p).ctx("Картинка")?;
    let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    };
    Ok(Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))))
}

#[tauri::command]
pub fn remove_image(kind: String) {
    if let Some(p) = image_file(&kind) {
        let _ = std::fs::remove_file(p);
    }
}

/// Starts AniBlox with Windows, straight into the tray (HKCU Run key, no admin rights needed).
pub fn set_autostart(on: bool) -> Res<()> {
    // the settings are shared with the real AniBlox: a test build must not point autostart at itself
    if crate::util::TEST {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
        let run = winreg::RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", KEY_SET_VALUE)
            .ctx("Автозапуск")?;
        if on {
            let exe = std::env::current_exe().ctx("Автозапуск")?;
            run.set_value("AniBlox", &format!("\"{}\" --tray", exe.display())).ctx("Не удалось включить автозапуск")?;
        } else {
            let _ = run.delete_value("AniBlox");
        }
    }
    #[cfg(not(windows))]
    let _ = on;
    Ok(())
}

#[cfg(test)]
mod installer_tests {
    use super::pick_installer;

    #[test]
    fn picks_by_processor() {
        let both = vec!["https://x/AniBlox_0.2.0_arm64-setup.exe".to_string(), "https://x/AniBlox_0.2.0_x64-setup.exe".to_string()];
        let want = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
        assert!(pick_installer(&both).unwrap().contains(want));
        let old = vec!["https://x/AniBlox_0.1.0_x64-setup.exe".to_string()];
        assert!(pick_installer(&old).is_some());
        assert_eq!(pick_installer(&[]), None);
    }

    #[test]
    fn prefers_update_installers() {
        let new = vec!["https://x/AniBlox_0.1.4_x64-setup.exe".to_string(), "https://x/AniBlox_0.1.4_x64-update.exe".to_string()];
        assert_eq!(super::update_installers(new), vec!["https://x/AniBlox_0.1.4_x64-update.exe".to_string()]);
        let old = vec!["https://x/AniBlox_0.1.3_x64-setup.exe".to_string(), "https://x/notes.txt".to_string()];
        assert_eq!(super::notes_in("A\n<!-- ru -->\nБ", true), "Б");
        assert_eq!(super::notes_in("A\n<!-- ru -->\nБ", false), "A");
        assert_eq!(super::notes_in("A", true), "A");
        assert_eq!(super::update_installers(old), vec!["https://x/AniBlox_0.1.3_x64-setup.exe".to_string()]);
    }
}
