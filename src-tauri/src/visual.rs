//! Visual mod constructor: the loading screen, the sky and the effects (fire, smoke, sparkles,
//! explosions, force field), each recoloured or replaced with the player's own picture.
//!
//! Made files live in Assets\visual\<path in the version folder> (so mod sets carry them) and
//! are laid over Roblox by mods.rs like any other mod. They are built from this Roblox
//! version's own files, in the same format: PNG stays PNG, JPG stays JPG, and DDS textures
//! (effects; the sky's .tex is DDS too) are compressed back to the same DXT kind, size and number
//! of mip levels. Only pictures change: Roblox decides in its code when and how it draws them,
//! and a game can use its own sky or effects instead.

use crate::settings::SettingsStore;
use crate::util::{Ctx, Res};
use serde::Serialize;
use std::path::PathBuf;


struct Def {
    id: &'static str,
    cat: &'static str,
    ru: &'static str,
    en: &'static str,
    /// every file of the item (relative to the version folder)
    files: &'static [&'static str],
    /// the ones a colour goes to (masks and fades are left alone)
    recolor: &'static [&'static str],
    /// the one a picture goes to; the sky takes six
    replace: &'static str,
}

const DEFS: &[Def] = &[
    Def { id: "tilt", cat: "loading", ru: "Значок загрузки", en: "Loading badge", files: &["content/textures/loading/robloxTilt.png"], recolor: &["content/textures/loading/robloxTilt.png"], replace: "content/textures/loading/robloxTilt.png" },
    Def { id: "tiltred", cat: "loading", ru: "Значок загрузки (второй)", en: "Loading badge (second)", files: &["content/textures/loading/robloxTiltRed.png"], recolor: &["content/textures/loading/robloxTiltRed.png"], replace: "content/textures/loading/robloxTiltRed.png" },
    Def { id: "circle", cat: "loading", ru: "Кольцо загрузки", en: "Loading ring", files: &["content/textures/loading/loadingCircle.png"], recolor: &["content/textures/loading/loadingCircle.png"], replace: "content/textures/loading/loadingCircle.png" },
    Def { id: "logo", cat: "loading", ru: "Логотип Roblox", en: "Roblox logo", files: &["content/textures/loading/robloxlogo.png"], recolor: &["content/textures/loading/robloxlogo.png"], replace: "content/textures/loading/robloxlogo.png" },
    Def { id: "bglight", cat: "loading", ru: "Фон (светлый)", en: "Background (light)", files: &["content/textures/loading/loadingTexture.png"], recolor: &["content/textures/loading/loadingTexture.png"], replace: "content/textures/loading/loadingTexture.png" },
    Def { id: "bgdark", cat: "loading", ru: "Фон (тёмный)", en: "Background (dark)", files: &["content/textures/loading/darkLoadingTexture.png"], recolor: &["content/textures/loading/darkLoadingTexture.png"], replace: "content/textures/loading/darkLoadingTexture.png" },
    Def { id: "vignette", cat: "loading", ru: "Затемнение краёв", en: "Edge shade", files: &["content/textures/loading/loadingvignette.png"], recolor: &["content/textures/loading/loadingvignette.png"], replace: "content/textures/loading/loadingvignette.png" },
    Def { id: "cancel", cat: "loading", ru: "Крестик отмены", en: "Cancel cross", files: &["content/textures/loading/cancelButton.png"], recolor: &["content/textures/loading/cancelButton.png"], replace: "content/textures/loading/cancelButton.png" },
    Def {
        id: "sky",
        cat: "sky",
        ru: "Небо (6 сторон)",
        en: "Sky (6 sides)",
        files: &["PlatformContent/pc/textures/sky/sky512_bk.tex", "PlatformContent/pc/textures/sky/sky512_dn.tex", "PlatformContent/pc/textures/sky/sky512_ft.tex", "PlatformContent/pc/textures/sky/sky512_lf.tex", "PlatformContent/pc/textures/sky/sky512_rt.tex", "PlatformContent/pc/textures/sky/sky512_up.tex"],
        recolor: &["PlatformContent/pc/textures/sky/sky512_bk.tex", "PlatformContent/pc/textures/sky/sky512_dn.tex", "PlatformContent/pc/textures/sky/sky512_ft.tex", "PlatformContent/pc/textures/sky/sky512_lf.tex", "PlatformContent/pc/textures/sky/sky512_rt.tex", "PlatformContent/pc/textures/sky/sky512_up.tex"],
        replace: "PlatformContent/pc/textures/sky/sky512_ft.tex",
    },
    Def { id: "sun", cat: "sky", ru: "Солнце", en: "Sun", files: &["content/sky/sun.jpg"], recolor: &["content/sky/sun.jpg"], replace: "content/sky/sun.jpg" },
    Def { id: "moon", cat: "sky", ru: "Луна", en: "Moon", files: &["content/sky/moon.jpg"], recolor: &["content/sky/moon.jpg"], replace: "content/sky/moon.jpg" },
    Def {
        id: "fire",
        cat: "effects",
        ru: "Огонь",
        en: "Fire",
        files: &["content/textures/particles/fire_main.dds", "content/textures/particles/fire_color.dds", "content/textures/particles/fire_sparks_main.dds", "content/textures/particles/fire_sparks_color.dds"],
        recolor: &["content/textures/particles/fire_main.dds", "content/textures/particles/fire_color.dds", "content/textures/particles/fire_sparks_main.dds", "content/textures/particles/fire_sparks_color.dds"],
        replace: "content/textures/particles/fire_main.dds",
    },
    Def { id: "smoke", cat: "effects", ru: "Дым", en: "Smoke", files: &["content/textures/particles/smoke_main.dds", "content/textures/particles/smoke_color.dds"], recolor: &["content/textures/particles/smoke_main.dds", "content/textures/particles/smoke_color.dds"], replace: "content/textures/particles/smoke_main.dds" },
    Def {
        id: "sparkles",
        cat: "effects",
        ru: "Искры",
        en: "Sparkles",
        files: &["content/textures/particles/sparkles_main.dds", "content/textures/particles/sparkles_color.dds", "content/textures/sparkle.png"],
        recolor: &["content/textures/particles/sparkles_main.dds", "content/textures/particles/sparkles_color.dds", "content/textures/sparkle.png"],
        replace: "content/textures/particles/sparkles_main.dds",
    },
    Def {
        id: "explosion",
        cat: "effects",
        ru: "Взрыв",
        en: "Explosion",
        files: &[
            "content/textures/particles/explosion01_core_main.dds", "content/textures/particles/explosion_color.dds", "content/textures/particles/explosion01_implosion_main.dds", "content/textures/particles/explosion01_implosion_color.png",
            "content/textures/particles/explosion01_shockwave_main.dds", "content/textures/particles/explosion01_smoke_main.dds", "content/textures/particles/explosion01_smoke_color_new.dds", "content/textures/explosion.png",
        ],
        recolor: &[
            "content/textures/particles/explosion01_core_main.dds", "content/textures/particles/explosion_color.dds", "content/textures/particles/explosion01_implosion_main.dds", "content/textures/particles/explosion01_implosion_color.png",
            "content/textures/particles/explosion01_shockwave_main.dds", "content/textures/particles/explosion01_smoke_main.dds", "content/textures/particles/explosion01_smoke_color_new.dds", "content/textures/explosion.png",
        ],
        replace: "content/textures/particles/explosion01_core_main.dds",
    },
    Def {
        id: "forcefield",
        cat: "effects",
        ru: "Силовое поле",
        en: "Force field",
        files: &["content/textures/particles/forcefield_vortex_main.dds", "content/textures/particles/forcefield_vortex_color.dds", "content/textures/particles/forcefield_glow_main.dds", "content/textures/particles/forcefield_glow_color.dds"],
        recolor: &["content/textures/particles/forcefield_vortex_main.dds", "content/textures/particles/forcefield_vortex_color.dds", "content/textures/particles/forcefield_glow_main.dds", "content/textures/particles/forcefield_glow_color.dds"],
        replace: "content/textures/particles/forcefield_vortex_main.dds",
    },
];

/// Assets\visual: the constructor's files, by their path in the version folder.
pub fn dir() -> PathBuf {
    crate::mods::assets_dir().join("visual")
}

fn made(rel: &str) -> PathBuf {
    dir().join(rel)
}

/// What the constructor lays over Roblox (mods.rs puts it on top of everything else).
pub fn files() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    for d in DEFS {
        for rel in d.files {
            let p = made(rel);
            if p.is_file() {
                out.push((rel.to_string(), p));
            }
        }
    }
    out
}

fn version_dir(store: &SettingsStore) -> Res<PathBuf> {
    crate::deploy::installed_dir(&store.get()).ok_or_else(|| "Сначала установите Roblox — конструктор берёт картинки из его файлов".to_string())
}

fn original(store: &SettingsStore, rel: &str) -> Option<Vec<u8>> {
    let dir = version_dir(store).ok()?;
    crate::mods::original_file(&dir, &crate::deploy::installed().version_guid, rel)
}

// ── Pictures in and out of Roblox's formats ──

struct Dds {
    width: u32,
    height: u32,
    mips: u32,
    format: texpresso::Format,
    header: Vec<u8>,
}

fn dds_head(bytes: &[u8]) -> Option<Dds> {
    if bytes.len() < 128 || &bytes[..4] != b"DDS " {
        return None;
    }
    let u = |o: usize| u32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]);
    let format = match &bytes[84..88] {
        b"DXT1" => texpresso::Format::Bc1,
        b"DXT3" => texpresso::Format::Bc2,
        b"DXT5" => texpresso::Format::Bc3,
        _ => return None,
    };
    Some(Dds { height: u(12), width: u(16), mips: u(28).max(1), format, header: bytes[..128].to_vec() })
}

/// The picture (top level, RGBA) of a file in any of the handled formats.
fn decode(rel: &str, bytes: &[u8]) -> Res<image::RgbaImage> {
    if rel.ends_with(".dds") || rel.ends_with(".tex") {
        let h = dds_head(bytes).ok_or("Неизвестный формат текстуры")?;
        let mut rgba = vec![0u8; (h.width * h.height * 4) as usize];
        let size = h.format.compressed_size(h.width as usize, h.height as usize);
        let data = bytes.get(128..128 + size).ok_or("Текстура обрезана")?;
        h.format.decompress(data, h.width as usize, h.height as usize, &mut rgba);
        return image::RgbaImage::from_raw(h.width, h.height, rgba).ok_or_else(|| "Текстура".into());
    }
    Ok(image::load_from_memory(bytes).map_err(|e| format!("Картинка: {e}"))?.to_rgba8())
}

/// `img` in the format and size of the original `orig` (same DXT kind and mip levels for DDS).
fn encode(rel: &str, orig: &[u8], img: &image::RgbaImage) -> Res<Vec<u8>> {
    use image::imageops::FilterType;
    if rel.ends_with(".dds") || rel.ends_with(".tex") {
        let h = dds_head(orig).ok_or("Неизвестный формат текстуры")?;
        let mut out = h.header.clone();
        let mut level = image::imageops::resize(img, h.width, h.height, FilterType::Lanczos3);
        let params = texpresso::Params { algorithm: texpresso::Algorithm::RangeFit, ..Default::default() };
        for i in 0..h.mips {
            let (w, hh) = (level.width() as usize, level.height() as usize);
            let mut buf = vec![0u8; h.format.compressed_size(w, hh)];
            h.format.compress(level.as_raw(), w, hh, params, &mut buf);
            out.extend_from_slice(&buf);
            if i + 1 < h.mips {
                let (nw, nh) = ((w / 2).max(1) as u32, (hh / 2).max(1) as u32);
                level = image::imageops::resize(&level, nw, nh, FilterType::Triangle);
            }
        }
        return Ok(out);
    }
    let (w, hh) = image::load_from_memory(orig).map(|i| (i.width(), i.height())).unwrap_or((img.width(), img.height()));
    let sized = if (img.width(), img.height()) == (w, hh) { img.clone() } else { image::imageops::resize(img, w, hh, FilterType::Lanczos3) };
    let mut out = std::io::Cursor::new(Vec::new());
    if rel.ends_with(".jpg") || rel.ends_with(".jpeg") {
        let rgb = image::DynamicImage::ImageRgba8(sized).to_rgb8();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92).encode_image(&rgb).map_err(|e| e.to_string())?;
    } else {
        sized.write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    }
    Ok(out.into_inner())
}

fn rgb_of(hex: &str) -> Res<[f32; 3]> {
    let h = hex.trim_start_matches('#');
    let v = u32::from_str_radix(h, 16).map_err(|_| "Цвет")?;
    if h.len() != 6 {
        return Err("Цвет".into());
    }
    Ok([((v >> 16) & 255) as f32 / 255.0, ((v >> 8) & 255) as f32 / 255.0, (v & 255) as f32 / 255.0])
}

fn hsl(c: [f32; 3]) -> (f32, f32, f32) {
    let (mx, mn) = (c[0].max(c[1]).max(c[2]), c[0].min(c[1]).min(c[2]));
    let l = (mx + mn) / 2.0;
    if mx - mn < 1e-6 {
        return (0.0, 0.0, l);
    }
    let d = mx - mn;
    let s = if l > 0.5 { d / (2.0 - mx - mn) } else { d / (mx + mn) };
    let h = if mx == c[0] { (c[1] - c[2]) / d + if c[1] < c[2] { 6.0 } else { 0.0 } } else if mx == c[1] { (c[2] - c[0]) / d + 2.0 } else { (c[0] - c[1]) / d + 4.0 };
    (h / 6.0, s, l)
}

fn from_hsl(h: f32, s: f32, l: f32) -> [f32; 3] {
    if s <= 0.0 {
        return [l, l, l];
    }
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let f = |mut t: f32| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    [f(h + 1.0 / 3.0), f(h), f(h - 1.0 / 3.0)]
}

/// Colours a picture: grey and white ones are tinted (white becomes the colour, shading stays),
/// coloured ones get the colour's hue with their own lightness, so gradients keep their shape.
fn recolor(img: &image::RgbaImage, color: [f32; 3]) -> image::RgbaImage {
    let (th, ts, _) = hsl(color);
    let (mut sat, mut n) = (0f32, 0f32);
    for p in img.pixels() {
        if p[3] > 16 {
            sat += hsl([p[0] as f32 / 255.0, p[1] as f32 / 255.0, p[2] as f32 / 255.0]).1;
            n += 1.0;
        }
    }
    let grey = n == 0.0 || sat / n < 0.15;
    let mut out = img.clone();
    for p in out.pixels_mut() {
        let c = [p[0] as f32 / 255.0, p[1] as f32 / 255.0, p[2] as f32 / 255.0];
        let r = if grey {
            let lum = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
            // the brightest parts keep a little white, like a glowing core
            let glow = ((lum - 0.8) / 0.2).clamp(0.0, 1.0) * 0.45;
            [0, 1, 2].map(|i| color[i] * lum + (1.0 - color[i]) * glow * lum)
        } else {
            let (_, s, l) = hsl(c);
            from_hsl(th, (ts * 0.65 + s * 0.35).min(1.0), l)
        };
        for i in 0..3 {
            p[i] = (r[i].clamp(0.0, 1.0) * 255.0).round() as u8;
        }
    }
    out
}

fn write_made(rel: &str, bytes: &[u8]) -> Res<()> {
    let p = made(rel);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).ctx("Папка модов")?;
    }
    std::fs::write(p, bytes).ctx("Не удалось сохранить мод")
}

fn def(id: &str) -> Res<&'static Def> {
    DEFS.iter().find(|d| d.id == id).ok_or_else(|| "Нет такого элемента".into())
}

// ── Undo: the files an action is about to change are put aside first ──

fn undo_root() -> PathBuf {
    crate::util::data_dir().join("visual-undo")
}

/// Puts aside how the items' files are now; returns the token that brings it back.
fn snapshot(defs: &[&Def]) -> Res<String> {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let token = format!("{t}-{}", N.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let dir = undo_root().join(&token);
    std::fs::create_dir_all(&dir).ctx("Отмена")?;
    let mut rels: Vec<String> = Vec::new();
    for d in defs {
        for rel in d.files {
            rels.push(rel.to_string());
            let p = made(rel);
            if p.is_file() {
                let to = dir.join("files").join(rel);
                if let Some(parent) = to.parent() {
                    std::fs::create_dir_all(parent).ctx("Отмена")?;
                }
                std::fs::copy(&p, to).ctx("Отмена")?;
            }
        }
    }
    crate::util::write_json(&dir.join("files.json"), &rels)?;
    // only the last 40 steps are kept
    if let Ok(rd) = std::fs::read_dir(undo_root()) {
        let mut all: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        all.sort();
        let extra = all.len().saturating_sub(40);
        for old in all.into_iter().take(extra) {
            let _ = std::fs::remove_dir_all(old);
        }
    }
    Ok(token)
}

/// Brings back what a token put aside; returns a token for doing it again (redo).
#[tauri::command]
pub fn visual_restore(store: tauri::State<'_, SettingsStore>, token: String) -> Res<String> {
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return Err("Нечего отменять".into());
    }
    let dir = undo_root().join(&token);
    let rels: Vec<String> = crate::util::read_json(&dir.join("files.json")).ok_or("Этот шаг уже нельзя отменить")?;
    let defs: Vec<&Def> = DEFS.iter().filter(|d| d.files.iter().any(|f| rels.iter().any(|r| r == f))).collect();
    let back = snapshot(&defs)?;
    for rel in &rels {
        if !DEFS.iter().any(|d| d.files.contains(&rel.as_str())) {
            continue;
        }
        let _ = std::fs::remove_file(made(rel));
        let saved = dir.join("files").join(rel);
        if saved.is_file() {
            if let Some(parent) = made(rel).parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::copy(&saved, made(rel)).ctx("Отмена")?;
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    crate::mods::refresh(&store.get());
    Ok(back)
}

fn chosen(ids: &[String]) -> Vec<&'static Def> {
    DEFS.iter().filter(|d| ids.is_empty() || ids.iter().any(|i| i == d.id)).collect()
}

// ── Commands ──

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualItem {
    pub id: String,
    pub cat: String,
    pub name: String,
    /// changed by the player
    pub changed: bool,
    /// a small PNG (base64) of how it looks now
    pub preview: String,
    /// sky: six pictures
    pub faces: u8,
}

fn preview_png(img: &image::RgbaImage) -> String {
    use base64::Engine;
    let t = image::imageops::thumbnail(img, 96.min(img.width()).max(1), (96 * img.height() / img.width().max(1)).clamp(1, 96));
    let mut out = std::io::Cursor::new(Vec::new());
    let _ = t.write_to(&mut out, image::ImageFormat::Png);
    base64::engine::general_purpose::STANDARD.encode(out.into_inner())
}

/// Every item with a preview (the made file if there is one, else this Roblox version's own).
#[tauri::command]
pub async fn visual_items(app: tauri::AppHandle) -> Res<Vec<VisualItem>> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SettingsStore>();
        let ru = store.get().is_ru();
        version_dir(&store)?;
        let mut out = Vec::new();
        for d in DEFS {
            let changed = d.files.iter().any(|f| made(f).is_file());
            let show = if made(d.replace).is_file() { std::fs::read(made(d.replace)).ok() } else { original(&store, d.replace) };
            // an item this Roblox version doesn't have isn't offered
            let Some(bytes) = show else { continue };
            let preview = decode(d.replace, &bytes).map(|i| preview_png(&i)).unwrap_or_default();
            out.push(VisualItem {
                id: d.id.into(),
                cat: d.cat.into(),
                name: if ru { d.ru.into() } else { d.en.into() },
                changed,
                preview,
                faces: if d.id == "sky" { 6 } else { 1 },
            });
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn recolor_def(store: &SettingsStore, d: &Def, color: [f32; 3]) -> Res<usize> {
    let mut n = 0;
    for rel in d.recolor {
        let Some(orig) = original(store, rel) else { continue };
        let img = decode(rel, &orig)?;
        write_made(rel, &encode(rel, &orig, &recolor(&img, color))?)?;
        n += 1;
    }
    Ok(n)
}

/// Recolours items (ids; empty = every item of the constructor) from Roblox's own pictures.
/// Returns the undo token.
#[tauri::command]
pub async fn visual_recolor(app: tauri::AppHandle, ids: Vec<String>, color: String) -> Res<String> {
    use tauri::Manager;
    let color = rgb_of(&color)?;
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SettingsStore>();
        version_dir(&store)?;
        let defs = chosen(&ids);
        let token = snapshot(&defs)?;
        for d in defs {
            recolor_def(&store, d, color)?;
        }
        crate::mods::refresh(&store.get());
        Ok(token)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The player's pictures (PNG, base64) for an item: one, or six for the sky (in the order
/// bk, dn, ft, lf, rt, up). Each is fitted to the original's size and format.
#[tauri::command]
pub async fn visual_replace(app: tauri::AppHandle, id: String, pngs: Vec<String>) -> Res<String> {
    use base64::Engine;
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SettingsStore>();
        let d = def(&id)?;
        let targets: Vec<&str> = if d.id == "sky" { d.files.to_vec() } else { vec![d.replace] };
        if pngs.len() != targets.len() {
            return Err(if d.id == "sky" { "Для неба нужно 6 картинок — по одной на каждую сторону".to_string() } else { "Нужна одна картинка".to_string() });
        }
        let token = snapshot(&[d])?;
        for (rel, b64) in targets.iter().zip(&pngs) {
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|_| "Картинка повреждена")?;
            let img = image::load_from_memory(&bytes).map_err(|e| format!("Картинка: {e}"))?.to_rgba8();
            let orig = original(&store, rel).ok_or("Этого файла нет в установленной версии Roblox")?;
            write_made(rel, &encode(rel, &orig, &img)?)?;
        }
        crate::mods::refresh(&store.get());
        Ok(token)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Back to Roblox's own (ids; empty = everything in the constructor).
#[tauri::command]
pub fn visual_reset(store: tauri::State<'_, SettingsStore>, ids: Vec<String>) -> Res<String> {
    let defs = chosen(&ids);
    let token = snapshot(&defs)?;
    for d in defs {
        for rel in d.files {
            let _ = std::fs::remove_file(made(rel));
        }
    }
    crate::mods::refresh(&store.get());
    Ok(token)
}

/// Which face a sky picture is, by its file name ("sky_bk.png", "Back.jpg"…).
#[tauri::command]
pub fn visual_sky_face(name: String) -> Option<u8> {
    let n = name.to_lowercase();
    let stem = n.rsplit(['/', '\\']).next().unwrap_or(&n);
    let stem = stem.rsplit_once('.').map(|(a, _)| a).unwrap_or(stem);
    let words = [("bk", &["bk", "back", "behind"][..]), ("dn", &["dn", "down", "bottom", "bot"]), ("ft", &["ft", "front"]), ("lf", &["lf", "left"]), ("rt", &["rt", "right"]), ("up", &["up", "top"])];
    for (i, (_, names)) in words.iter().enumerate() {
        // whole words ("sky_bk"), or a long name at the end ("SkyLeft"): "ft" alone would match "left"
        if names.iter().any(|w| stem.split(|c: char| !c.is_alphanumeric()).any(|p| p == *w) || (w.len() >= 4 && stem.ends_with(w))) {
            return Some(i as u8);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dds_round_trip() {
        // a 16×16 DXT5 with 5 mip levels, made from scratch
        let mut head = vec![0u8; 128];
        head[..4].copy_from_slice(b"DDS ");
        head[12..16].copy_from_slice(&16u32.to_le_bytes());
        head[16..20].copy_from_slice(&16u32.to_le_bytes());
        head[28..32].copy_from_slice(&5u32.to_le_bytes());
        head[84..88].copy_from_slice(b"DXT5");
        let img = image::RgbaImage::from_fn(16, 16, |x, y| image::Rgba([(x * 16) as u8, (y * 16) as u8, 128, 255]));
        let made = encode("a.dds", &head, &img).unwrap();
        // 16 + 4 + 1 + 1 + 1 blocks of 16 bytes
        assert_eq!(made.len(), 128 + (16 + 4 + 1 + 1 + 1) * 16);
        let back = decode("a.dds", &made).unwrap();
        assert_eq!((back.width(), back.height()), (16, 16));
        let p = back.get_pixel(15, 0);
        assert!(p[0] > 170 && p[1] < 40, "{p:?}");
    }

    #[test]
    fn recolor_keeps_shape() {
        let img = image::RgbaImage::from_fn(4, 1, |x, _| image::Rgba([(x * 80) as u8, (x * 80) as u8, (x * 80) as u8, 255]));
        let r = recolor(&img, [1.0, 0.0, 0.0]);
        assert_eq!(r.get_pixel(0, 0)[0], 0);
        assert!(r.get_pixel(3, 0)[0] > 200 && r.get_pixel(3, 0)[1] < 80);
    }

    #[test]
    fn sky_faces_by_name() {
        assert_eq!(visual_sky_face("Sky_Back.png".into()), Some(0));
        assert_eq!(visual_sky_face("skybox_up.jpg".into()), Some(5));
        assert_eq!(visual_sky_face("C:\\x\\Left.png".into()), Some(3));
        assert_eq!(visual_sky_face("photo.png".into()), None);
        assert_eq!(visual_sky_face("SkyLeft.png".into()), Some(3));
        assert_eq!(visual_sky_face("sky_ft.png".into()), Some(2));
    }
}
