//! Colour theme: the installed Roblox's own icons (BuilderIcons font, FoundationImages sprite
//! sheets, top bar and menu textures) recoloured with a gradient by Froststrap's mod generator
//! (github.com/Froststrap/mod-generator, MPL-2.0). Static theme packs go stale with each Roblox
//! update; this one is made again from the current files whenever Roblox or the colours change.
//! The result lies in %LOCALAPPDATA%\AniBlox\Theme\mod and joins the mods overlay.

use crate::settings::{ModSettings, SettingsStore, ThemeSettings};
use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

/// Roblox packages the generator reads: manifest name and the generator's own name for it.
const PACKAGES: [(&str, &str); 3] = [
    ("extracontent-luapackages.zip", "extracontent-luapackages"),
    ("extracontent-textures.zip", "extracontent-textures"),
    ("content-textures2.zip", "content-textures2"),
];

fn root() -> PathBuf {
    data_dir().join("Theme")
}
fn out_dir() -> PathBuf {
    root().join("mod")
}

/// What the files in Theme\mod were made from.
#[derive(Serialize, Deserialize, Default, PartialEq, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Made {
    guid: String,
    theme: Option<ThemeSettings>,
}

fn made() -> Made {
    read_json(&root().join("made.json")).unwrap_or_default()
}

/// The theme files are for this Roblox and these colours.
fn fresh(t: &ThemeSettings) -> bool {
    let m = made();
    m.guid == crate::deploy::installed().version_guid && m.theme.as_ref() == Some(t) && out_dir().is_dir()
}

/// Theme files for the overlay (only when on and made for the installed Roblox).
pub fn files(m: &ModSettings) -> Vec<(String, PathBuf)> {
    if !m.theme.on || made().guid != crate::deploy::installed().version_guid {
        return Vec::new();
    }
    let dir = out_dir();
    let mut all = Vec::new();
    crate::mods::walk_pub(&dir, &dir, &mut all);
    all.into_iter().filter_map(|(rel, p)| crate::mods::clean_rel(&rel).map(|r| (r, p))).collect()
}

fn color_arg(t: &ThemeSettings) -> Res<String> {
    let cols: Vec<String> = t
        .colors
        .iter()
        .map(|c| c.trim().trim_start_matches('#').to_ascii_uppercase())
        .filter(|c| c.len() == 6 && c.chars().all(|ch| ch.is_ascii_hexdigit()))
        .take(4)
        .collect();
    if cols.is_empty() {
        return Err("Не выбран цвет темы".into());
    }
    Ok(cols.join(","))
}

/// Makes the theme for the installed Roblox when it is missing or out of date.
/// `progress`: 0..1 while working.
pub async fn ensure(settings: &crate::settings::Settings, progress: std::sync::Arc<dyn Fn(f64) + Send + Sync>) -> Res<bool> {
    let t = settings.mods.theme.clone();
    if !t.on || fresh(&t) {
        return Ok(false);
    }
    let inst = crate::deploy::installed();
    if inst.version_guid.is_empty() {
        return Err("Roblox ещё не установлен".into());
    }
    let color = color_arg(&t)?;
    progress(0.02);
    let names: Vec<&str> = PACKAGES.iter().map(|(n, _)| *n).collect();
    let zips = crate::deploy::installed_packages(&names).await?;
    progress(0.4);

    let hash = inst.version_guid.trim_start_matches("version-").to_string();
    let cache = root().join("cache");
    std::fs::create_dir_all(&cache).ctx("Папка темы")?;
    for (zip, (_, kind)) in zips.iter().zip(PACKAGES) {
        let to = cache.join(format!("{kind}-{hash}.zip"));
        if to.metadata().map(|m| m.len()).ok() != zip.metadata().map(|m| m.len()).ok() {
            let _ = std::fs::remove_file(&to);
            if std::fs::hard_link(zip, &to).is_err() {
                std::fs::copy(zip, &to).ctx("Папка темы")?;
            }
        }
    }

    let part = root().join("mod.part");
    let _ = std::fs::remove_dir_all(&part);
    let cfg = serde_json::json!({
        "output": part,
        "cacheDir": cache,
        "color": color,
        "angle": t.angle,
        "cursors": t.cursors,
        "shiftlock": t.shiftlock,
        "emoteWheel": t.emote_wheel,
        "robloxVersion": inst.version,
        "versionHash": inst.version_guid,
        "generatorVersion": concat!("AniBlox ", env!("CARGO_PKG_VERSION")),
    });
    let cfg: modgenerator::generate::GenerateConfig = serde_json::from_value(cfg).map_err(|e| e.to_string())?;
    let p2 = progress.clone();
    tokio::task::spawn_blocking(move || {
        let report = move |p: modgenerator::generate::Progress| {
            use modgenerator::generate::Stage;
            let (from, span) = match p.stage {
                Stage::Downloading => (0.4, 0.05),
                Stage::Extracting => (0.45, 0.15),
                Stage::Recoloring => (0.6, 0.35),
                Stage::Finishing => (0.95, 0.05),
            };
            let f = if p.total > 0 { p.done as f64 / p.total as f64 } else { 0.0 };
            p2(from + span * f.min(1.0));
        };
        modgenerator::generate::generate(&cfg, &report).map(|_| ()).map_err(|e| format!("Тема не создана: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;

    // swap in the new files, then record what they were made from
    let out = out_dir();
    let _ = std::fs::remove_dir_all(&out);
    std::fs::rename(&part, &out).ctx("Папка темы")?;
    write_json(&root().join("made.json"), &Made { guid: inst.version_guid.clone(), theme: Some(t) })?;
    progress(1.0);
    Ok(true)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeStatus {
    /// made for the installed Roblox with the current colours
    pub ready: bool,
    /// Roblox version it was made for
    pub version: String,
}

#[tauri::command]
pub fn theme_status(store: tauri::State<'_, SettingsStore>) -> ThemeStatus {
    let t = store.get().mods.theme;
    ThemeStatus { ready: fresh(&t), version: crate::deploy::installed().version }
}

/// Makes the theme now (after the colours changed) and puts it into the Roblox folder.
#[tauri::command]
pub async fn theme_apply(app: AppHandle) -> Res<ThemeStatus> {
    let settings = app.state::<SettingsStore>().get();
    let a = app.clone();
    ensure(&settings, std::sync::Arc::new(move |f| {
        let _ = a.emit("theme:progress", f);
    }))
    .await?;
    let s2 = settings.clone();
    let _ = tokio::task::spawn_blocking(move || crate::mods::refresh(&s2)).await;
    let _ = app.emit("theme:progress", 1.0);
    Ok(ThemeStatus { ready: fresh(&settings.mods.theme), version: crate::deploy::installed().version })
}
