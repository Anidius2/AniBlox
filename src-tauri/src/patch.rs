//! Small signed updates between releases. The launcher asks the site for a short manifest keyed by
//! its own version; data files (lists, texts) are written into a patches folder that the app can
//! read, and an optional small program is run once. Everything is checked against AniBlox's public
//! key before it touches the disk or runs — an unsigned or tampered file is ignored and nothing
//! happens. Either kind can be turned off in Settings → Updates.
//!
//! This lets a limitation found after a release be fixed without everyone reinstalling: the launcher
//! already knows how to take a patch, so new small fixes reach it on their own. It only works from
//! the version this was added in onwards — older launchers don't know about the channel.

use crate::settings::SettingsStore;
use serde::Deserialize;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// AniBlox's public key (minisign). Only files signed with the matching private key — held by the
/// owner and by the build — are accepted. Changing this key is how a lost key is retired.
const PUBKEY: &str = "RWQlKhHJcrPWhAVxEpzLxDhN7qyxleZI4+oejurrnglNAAM2s6pCwUhG";

#[derive(Deserialize, Default)]
struct Manifest {
    #[serde(default)]
    data: Vec<Item>,
    #[serde(default)]
    exec: Option<Exec>,
}

#[derive(Deserialize)]
struct Item {
    /// a plain file name (no folders) the app reads from the patches folder
    name: String,
    url: String,
    /// the signature the signer produced (base64 of the minisign signature)
    sig: String,
}

#[derive(Deserialize)]
struct Exec {
    /// runs once per value: a new value means a new fix
    version: String,
    url: String,
    sig: String,
}

pub fn patches_dir() -> PathBuf {
    crate::util::data_dir().join("patches")
}

/// The bytes of a patched data file, if one has been applied. Other code can prefer this over its
/// built-in copy of a list. Returns None when there is no patch (the normal case).
#[allow(dead_code)]
pub fn data_file(name: &str) -> Option<Vec<u8>> {
    if !safe_name(name) {
        return None;
    }
    std::fs::read(patches_dir().join(name)).ok()
}

/// A plain file name, no folders, no hidden files: a patch can only write where it is meant to.
fn safe_name(n: &str) -> bool {
    !n.is_empty() && n.len() < 128 && !n.starts_with('.') && n.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// True only when `bytes` were signed with AniBlox's private key.
fn verify(bytes: &[u8], sig_b64: &str) -> bool {
    use base64::Engine;
    use minisign_verify::{PublicKey, Signature};
    let Ok(pk) = PublicKey::from_base64(PUBKEY) else { return false };
    // the manifest carries what the signer wrote into the .sig file: base64 of the minisign text
    let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(sig_b64.trim()) else { return false };
    let Ok(text) = String::from_utf8(raw) else { return false };
    let Ok(sig) = Signature::decode(&text) else { return false };
    pk.verify(bytes, &sig, false).is_ok()
}

async fn download(url: &str) -> Option<Vec<u8>> {
    let r = crate::deploy::http().get(url).timeout(Duration::from_secs(30)).send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    r.bytes().await.ok().map(|b| b.to_vec())
}

/// Checked a little after start, in the background.
pub fn check_on_start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        tauri::async_runtime::block_on(check(&app));
    });
}

async fn manifest() -> Option<Manifest> {
    let url = format!("{}/patch/{}.json", crate::system::SITE, env!("CARGO_PKG_VERSION"));
    let r = crate::deploy::http().get(&url).timeout(Duration::from_secs(10)).send().await.ok()?;
    // no manifest for this version (the usual case) comes back as 404
    if !r.status().is_success() {
        return None;
    }
    r.json().await.ok()
}

pub async fn check(app: &AppHandle) {
    let s = app.state::<SettingsStore>().get();
    if crate::util::TEST || (!s.patch_data && !s.patch_code) {
        return;
    }
    let Some(m) = manifest().await else { return };
    if s.patch_data {
        for it in &m.data {
            if !safe_name(&it.name) {
                continue;
            }
            if let Some(bytes) = download(&it.url).await {
                if verify(&bytes, &it.sig) {
                    let dir = patches_dir();
                    let _ = std::fs::create_dir_all(&dir);
                    if std::fs::write(dir.join(&it.name), &bytes).is_err() {
                        crate::util::log(format!("patch: could not write {}", it.name));
                    }
                } else {
                    crate::util::log(format!("patch: {} failed the signature check, ignored", it.name));
                }
            }
        }
    }
    if s.patch_code {
        if let Some(e) = &m.exec {
            apply_exec(app, e).await;
        }
    }
}

/// Code fixes already built into this copy of the launcher. When a version's installer is rebuilt
/// with a fix inside, the build writes that fix's id here, so the same fix isn't run a second time.
const INCLUDED: &str = include_str!("../patch-included.txt");

fn included(version: &str) -> bool {
    INCLUDED.lines().any(|l| l.trim() == version.trim())
}

async fn apply_exec(app: &AppHandle, e: &Exec) {
    if included(&e.version) {
        return;
    }
    let dir = patches_dir();
    let applied = dir.join("applied.txt");
    // run a given fix only once
    if std::fs::read_to_string(&applied).map(|v| v.trim() == e.version).unwrap_or(false) {
        return;
    }
    let Some(bytes) = download(&e.url).await else { return };
    if !verify(&bytes, &e.sig) {
        crate::util::log("patch: the code fix failed the signature check, ignored".to_string());
        return;
    }
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("patch.exe");
    if std::fs::write(&file, &bytes).is_err() {
        return;
    }
    // written before running, so a fix that keeps failing is not run again and again
    let _ = std::fs::write(&applied, &e.version);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let started = std::process::Command::new(&file).creation_flags(0x0800_0000).spawn().is_ok();
        if started {
            // a code fix is shown, unlike a silent data update
            crate::notify::info(app, if app.state::<SettingsStore>().get().is_ru() { "AniBlox получил обновление" } else { "AniBlox got an update" }.to_string());
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}
