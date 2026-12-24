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
    /// how AniBlox makes themes: a theme made by an older way is made again
    way: u32,
}

/// 2: background pictures added; 3: the loading glare too
const WAY: u32 = 3;

fn made() -> Made {
    read_json(&root().join("made.json")).unwrap_or_default()
}

/// The theme files are for this Roblox and these colours.
fn fresh(t: &ThemeSettings) -> bool {
    let m = made();
    m.way == WAY && m.guid == crate::deploy::installed().version_guid && m.theme.as_ref() == Some(t) && out_dir().is_dir()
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
/// One theme is made at a time: two runs at once (a launch while "Apply" works, or two clicks)
/// would delete each other's files in mod.part.
static MAKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn ensure(settings: &crate::settings::Settings, progress: std::sync::Arc<dyn Fn(f64) + Send + Sync>) -> Res<bool> {
    let t = settings.mods.theme.clone();
    if !t.on || fresh(&t) {
        return Ok(false);
    }
    let _one = MAKING.lock().await;
    // a run that was waiting may find the theme already made by the one before it
    if fresh(&t) {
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
    clear_dir(&part);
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

    if t.backgrounds {
        let (part2, cache2, t2) = (part.clone(), cache.clone(), t.clone());
        let hash2 = hash.clone();
        tokio::task::spawn_blocking(move || tint_backgrounds(&cache2, &hash2, &part2, &t2)).await.map_err(|e| e.to_string())??;
    }

    // swap in the new files, then record what they were made from
    let out = out_dir();
    clear_dir(&out);
    std::fs::rename(&part, &out).ctx("Папка темы")?;
    write_json(&root().join("made.json"), &Made { guid: inst.version_guid.clone(), theme: Some(t), way: WAY })?;
    progress(1.0);
    Ok(true)
}

/// Deletes a folder, a few times if needed: an antivirus or the search indexer can hold a file
/// that was just written for a moment ("access denied").
fn clear_dir(dir: &std::path::Path) {
    for _ in 0..5 {
        if !dir.exists() || std::fs::remove_dir_all(dir).is_ok() {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
}

/// Background pictures that are still files (most of the app's background is drawn by code inside
/// RobloxPlayerBeta.exe and can't be changed by files): (package, path inside it, path in Roblox).
const BACKGROUNDS: [(&str, &str, &str); 11] = [
    ("extracontent-textures", "ui/AvatarExperience/PPEWidgetBackgroundDarkTheme.png", "ExtraContent/textures"),
    ("extracontent-textures", "ui/LuaApp/graphic/player-tile-background-dark.png", "ExtraContent/textures"),
    ("extracontent-textures", "ui/LuaApp/graphic/GameDetailsBackground/abkg_general.jpg", "ExtraContent/textures"),
    ("extracontent-textures", "ui/LuaApp/graphic/GameDetailsBackground/loadingBkg_base.jpg", "ExtraContent/textures"),
    ("extracontent-textures", "ui/LuaApp/graphic/Auth/gradient_bg.jpg", "ExtraContent/textures"),
    // the glare running over grey placeholders while a page loads
    ("extracontent-textures", "ui/LuaApp/graphic/shimmer_darkTheme.png", "ExtraContent/textures"),
    ("extracontent-textures", "ui/LuaApp/graphic/shimmer_darkTheme@2x.png", "ExtraContent/textures"),
    ("content-textures2", "ui/Emotes/Large/CircleBackground.png", "content/textures"),
    ("content-textures2", "ui/Emotes/Large/CircleBackground@2x.png", "content/textures"),
    ("content-textures2", "ui/Emotes/Large/CircleBackground@3x.png", "content/textures"),
    ("content-textures2", "ui/Emotes/Small/CircleBackground.png", "content/textures"),
];

fn parse_colors(t: &ThemeSettings) -> Vec<[f32; 3]> {
    t.colors
        .iter()
        .filter_map(|c| {
            let c = c.trim().trim_start_matches('#');
            let v = u32::from_str_radix(c, 16).ok().filter(|_| c.len() == 6)?;
            Some([((v >> 16) & 255) as f32, ((v >> 8) & 255) as f32, (v & 255) as f32])
        })
        .collect()
}

fn luma(c: [f32; 3]) -> f32 {
    0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

/// The gradient at 0..1 along it.
fn at(cols: &[[f32; 3]], t: f32) -> [f32; 3] {
    if cols.len() == 1 {
        return cols[0];
    }
    let p = t.clamp(0.0, 1.0) * (cols.len() - 1) as f32;
    let i = (p as usize).min(cols.len() - 2);
    let f = p - i as f32;
    let (a, b) = (cols[i], cols[i + 1]);
    [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
}

/// Each pixel takes the gradient's colour at the same brightness (dark stays dark, alpha stays).
fn tint(img: &mut image::RgbaImage, cols: &[[f32; 3]], angle: f32) {
    let (w, h) = img.dimensions();
    let (dx, dy) = (angle.to_radians().cos(), -angle.to_radians().sin());
    let corners = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)].map(|(x, y): (f32, f32)| x * dx + y * dy);
    let (lo, hi) = (corners.iter().cloned().fold(f32::MAX, f32::min), corners.iter().cloned().fold(f32::MIN, f32::max));
    for (x, y, p) in img.enumerate_pixels_mut() {
        let u = x as f32 / (w.max(2) - 1) as f32;
        let v = y as f32 / (h.max(2) - 1) as f32;
        let c = at(cols, ((u * dx + v * dy) - lo) / (hi - lo).max(1e-6));
        let k = luma([p[0] as f32, p[1] as f32, p[2] as f32]) / luma(c).max(1.0);
        for i in 0..3 {
            p[i] = (c[i] * k).round().clamp(0.0, 255.0) as u8;
        }
    }
}

fn tint_backgrounds(cache: &std::path::Path, hash: &str, out: &std::path::Path, t: &ThemeSettings) -> Res<()> {
    use std::io::Read;
    let cols = parse_colors(t);
    if cols.is_empty() {
        return Ok(());
    }
    for kind in ["extracontent-textures", "content-textures2"] {
        let zip_path = cache.join(format!("{kind}-{hash}.zip"));
        let Ok(file) = std::fs::File::open(&zip_path) else { continue };
        let Ok(mut zip) = zip::ZipArchive::new(std::io::BufReader::new(file)) else { continue };
        // names in Roblox packages use backslashes and sometimes a leading one
        let names: Vec<String> = zip.file_names().map(String::from).collect();
        for (pkg, rel, prefix) in BACKGROUNDS.iter().filter(|b| b.0 == kind) {
            let _ = pkg;
            let Some(name) = names.iter().find(|n| n.trim_start_matches(['\\', '/']).replace('\\', "/").eq_ignore_ascii_case(rel)) else { continue };
            let mut bytes = Vec::new();
            if zip.by_name(name).ok().and_then(|mut f| f.read_to_end(&mut bytes).ok()).is_none() {
                continue;
            }
            let Ok(img) = image::load_from_memory(&bytes) else { continue };
            let mut img = img.to_rgba8();
            tint(&mut img, &cols, t.angle);
            let to = out.join(prefix).join(rel);
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent).ctx("Папка темы")?;
            }
            let saved = if rel.ends_with(".jpg") {
                image::DynamicImage::ImageRgba8(img).to_rgb8().save_with_format(&to, image::ImageFormat::Jpeg)
            } else {
                img.save_with_format(&to, image::ImageFormat::Png)
            };
            if let Err(e) = saved {
                crate::util::log(format!("theme background {rel}: {e}"));
            }
        }
    }
    Ok(())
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
