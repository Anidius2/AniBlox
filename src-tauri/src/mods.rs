//! File mods: before every launch AniBlox lays files over the Roblox version folder — the
//! built-in presets (death sound, cursor, font) and everything in %LOCALAPPDATA%\AniBlox\Mods,
//! which mirrors the version folder (Mods\content\sounds\ouch.ogg → content\sounds\ouch.ogg).
//! Originals are backed up once per version, so a removed mod brings the original back.
//!
//! Only data files under content / PlatformContent / ExtraContent are accepted. Program files
//! and scripts (.exe, .dll, .lua …) are never touched: changing them is modifying the client,
//! which Roblox bans for. Meshes are skipped too, like Bloxstrap does.

use crate::settings::{ModSettings, SettingsStore};
use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const ALLOWED_ROOTS: &[&str] = &["content", "platformcontent", "extracontent"];
const BLOCKED_EXT: &[&str] = &["exe", "dll", "lua", "luau", "mesh", "rbxm", "rbxmx", "bat", "cmd", "ps1", "sys"];

const DEATH: &str = "content/sounds/ouch.ogg";
const OOF: &str = "content/sounds/oof.ogg";
const CURSORS: [&str; 2] = ["content/textures/Cursors/KeyboardMouse/ArrowCursor.png", "content/textures/Cursors/KeyboardMouse/ArrowFarCursor.png"];
const SHIFT_LOCK: &str = "content/textures/MouseLockedCursor.png";
const FONT: &str = "content/fonts/CustomFont.ttf";
const FONT_ASSET: &str = "rbxasset://fonts/CustomFont.ttf";
const FAMILIES: &str = "content/fonts/families";
/// the chat emoji font
const EMOJI_FONT: &str = "content/fonts/TwemojiMozilla.ttf";
/// Emoji fonts made for Roblox (COLRv0, 100×100) by niksavc/rbxcustom-fontemojis (MIT; each font
/// keeps its own free licence). Pinned to one commit, fetched when picked, then kept in Assets.
const EMOJI_REPO: &str = "https://raw.githubusercontent.com/niksavc/rbxcustom-fontemojis/9f1a3a90dfab0f75e70fc4649c80ed7623a761b4/";
pub const EMOJI: &[(&str, &str)] = &[
    // Roblox's own (for the preview of "Roblox default")
    ("twemoji", "TwemojiMozilla.ttf"),
    ("catmoji", "Catmoji.ttf"),
    ("emojione", "EmojiOneMozilla.ttf"),
    ("win98", "Twemojiwin98se-17.0.ttf"),
    ("t3ch", "Twemojit3chguy-15.1.ttf"),
    ("mona", "Mona12ColorEmoji-17.0.ttf"),
    ("noto", "NotoEmoji-16.0.ttf"),
    ("openmoji", "OpenMoji-black-glyf-17.0.ttf"),
];
/// The character's own sounds, all in the client's content folder: replaced by the player's files.
pub const SOUNDS: &[(&str, &str)] = &[
    ("jump", "content/sounds/action_jump.mp3"),
    ("land", "content/sounds/action_jump_land.mp3"),
    ("steps", "content/sounds/action_footsteps_plastic.mp3"),
    ("fall", "content/sounds/action_falling.ogg"),
    ("swim", "content/sounds/action_swim.mp3"),
    ("getup", "content/sounds/action_get_up.mp3"),
    ("explosion", "content/sounds/impact_explosion_03.mp3"),
    ("splash", "content/sounds/impact_water.mp3"),
    ("slider", "content/sounds/volume_slider.ogg"),
];

pub fn mods_dir() -> PathBuf {
    data_dir().join("Mods")
}

pub fn assets_dir() -> PathBuf {
    data_dir().join("Assets")
}

fn state_path() -> PathBuf {
    data_dir().join("mods-state.json")
}

fn backup_dir(guid: &str) -> PathBuf {
    data_dir().join("ModBackup").join(guid)
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ModState {
    guid: String,
    /// files AniBlox has laid over the version folder
    files: Vec<String>,
    /// of those, files that didn't exist originally (removed instead of restored)
    created: Vec<String>,
}

/// "content\sounds\x.ogg" → "content/sounds/x.ogg"; None for anything outside the allowed set.
pub fn clean_rel(rel: &str) -> Option<String> {
    let parts: Vec<&str> = rel.split(['/', '\\']).filter(|p| !p.is_empty() && *p != ".").collect();
    if parts.len() < 2 || parts.iter().any(|p| *p == ".." || p.contains(':')) {
        return None;
    }
    if !ALLOWED_ROOTS.contains(&parts[0].to_ascii_lowercase().as_str()) {
        return None;
    }
    let ext = parts.last()?.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if BLOCKED_EXT.contains(&ext.as_str()) {
        return None;
    }
    // scripts that drive the in-game interface are off limits as well; inside LuaPackages only
    // pictures and fonts (the icon sprite sheets and the BuilderIcons font) and their glyph maps
    if parts.iter().any(|p| p.eq_ignore_ascii_case("scripts")) {
        return None;
    }
    if parts.iter().any(|p| p.eq_ignore_ascii_case("LuaPackages")) && !["png", "jpg", "jpeg", "ttf", "otf", "json"].contains(&ext.as_str()) {
        return None;
    }
    Some(parts.join("/"))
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

/// `walk` for other modules (the catalog's folders).
pub fn walk_pub(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    walk(root, dir, out)
}

/// Files in the user's Mods folder: (accepted relative path, file) and the rejected names.
pub fn user_mods() -> (Vec<(String, PathBuf)>, Vec<String>) {
    let root = mods_dir();
    let mut all = Vec::new();
    walk(&root, &root, &mut all);
    let mut ok = Vec::new();
    let mut bad = Vec::new();
    for (rel, path) in all {
        match clean_rel(&rel) {
            Some(r) => ok.push((r, path)),
            None => bad.push(rel),
        }
    }
    (ok, bad)
}

/// Reads a file of the version as Roblox shipped it (from the backup if AniBlox replaced it).
fn original(dir: &Path, guid: &str, rel: &str) -> Option<Vec<u8>> {
    let b = backup_dir(guid).join(rel);
    std::fs::read(if b.exists() { b } else { dir.join(rel) }).ok()
}

/// `original` for the constructor (visual.rs).
pub fn original_file(dir: &Path, guid: &str, rel: &str) -> Option<Vec<u8>> {
    original(dir, guid, rel)
}

fn custom_asset(kind: &str) -> Option<PathBuf> {
    let rd = std::fs::read_dir(assets_dir()).ok()?;
    // files only: Assets also holds folders (the emoji fonts cache is "emoji"), which aren't the player's file
    rd.flatten().map(|e| e.path()).find(|p| p.is_file() && p.file_stem().map(|s| s == kind).unwrap_or(false))
}

/// Everything that should lie over the version folder, path → bytes.
fn overlay(dir: &Path, guid: &str, m: &ModSettings) -> Res<BTreeMap<String, Vec<u8>>> {
    let mut out = BTreeMap::new();
    // catalog mods first: the player's own files and the picks below go over them
    for (rel, path) in crate::catalog::files(m) {
        out.insert(rel, std::fs::read(&path).ctx("Мод из каталога")?);
    }
    // the colour theme over them: it is made from this very Roblox version
    for (rel, path) in crate::theme::files(m) {
        out.insert(rel, std::fs::read(&path).ctx("Цветная тема")?);
    }
    let (files, _) = user_mods();
    for (rel, path) in files {
        out.insert(rel, std::fs::read(&path).ctx("Мод")?);
    }

    match m.death_sound.as_str() {
        "oof" => {
            if let Some(b) = original(dir, guid, OOF) {
                out.insert(DEATH.into(), b);
            }
        }
        "custom" => {
            if let Some(p) = custom_asset("death") {
                out.insert(DEATH.into(), std::fs::read(p).ctx("Свой звук смерти")?);
            }
        }
        _ => {}
    }

    for (slot, rel) in SOUNDS {
        if let Some(p) = custom_asset(&format!("snd-{slot}")) {
            out.insert((*rel).into(), std::fs::read(p).ctx("Свой звук")?);
        }
    }

    let emoji = match m.emoji.as_str() {
        "default" | "" | "twemoji" => None,
        "custom" => custom_asset("emoji"),
        k => Some(emoji_cache(k)).filter(|p| p.exists()),
    };
    if let Some(p) = emoji {
        out.insert(EMOJI_FONT.into(), std::fs::read(p).ctx("Эмодзи")?);
    }

    let cursor: Option<Vec<u8>> = match m.cursor.as_str() {
        "blocks" => Some(include_bytes!("../assets/cursor-blocks.png").to_vec()),
        "arrow" => Some(include_bytes!("../assets/cursor-arrow.png").to_vec()),
        "dot" => Some(include_bytes!("../assets/cursor-dot.png").to_vec()),
        "custom" => custom_asset("cursor").and_then(|p| std::fs::read(p).ok()),
        _ => None,
    };
    if let Some(c) = cursor {
        for rel in CURSORS {
            out.insert(rel.into(), c.clone());
        }
    }

    let lock: Option<Vec<u8>> = match m.shift_lock.as_str() {
        "blocks" => Some(include_bytes!("../assets/lock-blocks.png").to_vec()),
        "ring" => Some(include_bytes!("../assets/lock-ring.png").to_vec()),
        "plus" => Some(include_bytes!("../assets/lock-plus.png").to_vec()),
        "custom" => custom_asset("shiftlock").and_then(|p| std::fs::read(p).ok()),
        _ => None,
    };
    if let Some(l) = lock {
        out.insert(SHIFT_LOCK.into(), l);
    }

    let font: Option<Vec<u8>> = match m.font.as_str() {
        "aniblox" => Some(include_bytes!("../assets/fonts/aniblox.ttf").to_vec()),
        "comfortaa" => Some(include_bytes!("../assets/fonts/comfortaa.ttf").to_vec()),
        "unbounded" => Some(include_bytes!("../assets/fonts/unbounded.ttf").to_vec()),
        "nunito" => Some(include_bytes!("../assets/fonts/nunito.ttf").to_vec()),
        "pixel" => Some(include_bytes!("../assets/fonts/pixel.ttf").to_vec()),
        "rubikmono" => Some(include_bytes!("../assets/fonts/rubikmono.ttf").to_vec()),
        "custom" => match custom_asset("font") {
            Some(p) => Some(std::fs::read(p).ctx("Свой шрифт")?),
            None => None,
        },
        _ => None,
    };
    if let Some(font) = font {
        {
            out.insert(FONT.into(), font);
            // point every font family of the game interface at the custom file (as Bloxstrap does)
            let fam_dir = dir.join(FAMILIES);
            if let Ok(rd) = std::fs::read_dir(&fam_dir) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if !name.ends_with(".json") {
                        continue;
                    }
                    let rel = format!("{FAMILIES}/{name}");
                    let Some(bytes) = original(dir, guid, &rel) else { continue };
                    let Ok(mut json) = serde_json::from_slice::<serde_json::Value>(&bytes) else { continue };
                    if let Some(faces) = json.get_mut("faces").and_then(|f| f.as_array_mut()) {
                        for face in faces {
                            face["assetId"] = serde_json::Value::String(FONT_ASSET.into());
                        }
                        out.insert(rel, serde_json::to_vec_pretty(&json).ctx("Шрифт")?);
                    }
                }
            }
        }
    }
    // the constructor's own pictures last: each is a choice for exactly that file
    for (rel, path) in crate::visual::files() {
        out.insert(rel, std::fs::read(&path).ctx("Конструктор модов")?);
    }
    Ok(out)
}

/// Lays the mods over the version folder and undoes the ones that were removed.
/// Brings the installed Roblox's files in line with the mod picks now, while no Roblox is open
/// (files of a running Roblox may be in use; then the next launch does it).
pub fn refresh(settings: &crate::settings::Settings) {
    if crate::procs::roblox_running() {
        return;
    }
    let Some(dir) = crate::deploy::installed_dir(settings) else { return };
    let guid = crate::deploy::installed().version_guid;
    let _guard = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = apply_inner(&dir, &guid, &settings.mods) {
        crate::util::log(format!("mods: {e}"));
    }
}

/// The picks differ from what lies in the Roblox folder.
pub fn pending(dir: &Path, m: &ModSettings) -> bool {
    let state: ModState = read_json(&state_path()).unwrap_or_default();
    let guid = crate::deploy::installed().version_guid;
    match overlay(dir, &guid, m) {
        Ok(want) => {
            let mut a: Vec<&String> = want.keys().collect();
            let mut b: Vec<&String> = state.files.iter().collect();
            a.sort();
            b.sort();
            a != b || want.iter().any(|(rel, bytes)| std::fs::read(dir.join(rel)).ok().as_deref() != Some(bytes.as_slice()))
        }
        Err(_) => false,
    }
}

/// One apply at a time (the launch, a change of picks and Roblox closing may meet).
static APPLY: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn apply(dir: &Path, guid: &str, m: &ModSettings) -> Res<usize> {
    let _guard = APPLY.lock().unwrap_or_else(|e| e.into_inner());
    apply_inner(dir, guid, m)
}

fn apply_inner(dir: &Path, guid: &str, m: &ModSettings) -> Res<usize> {
    let mut state: ModState = read_json(&state_path()).unwrap_or_default();
    if state.guid != guid {
        // a fresh version folder: old backups belong to a version that no longer exists
        let _ = std::fs::remove_dir_all(data_dir().join("ModBackup"));
        state = ModState { guid: guid.to_string(), ..Default::default() };
    }
    let want = overlay(dir, guid, m)?;
    let backup = backup_dir(guid);

    // removed mods: put the originals back
    for rel in state.files.clone() {
        if want.contains_key(&rel) {
            continue;
        }
        let target = dir.join(&rel);
        if state.created.contains(&rel) {
            let _ = std::fs::remove_file(&target);
        } else if let Ok(b) = std::fs::read(backup.join(&rel)) {
            std::fs::write(&target, b).ctx("Не удалось вернуть исходный файл")?;
        }
        state.files.retain(|f| f != &rel);
        state.created.retain(|f| f != &rel);
    }

    for (rel, bytes) in &want {
        let target = dir.join(rel);
        if !state.files.contains(rel) {
            if target.exists() {
                let b = backup.join(rel);
                if let Some(parent) = b.parent() {
                    std::fs::create_dir_all(parent).ctx("Копия оригинала")?;
                }
                std::fs::copy(&target, &b).ctx("Копия оригинала")?;
            } else {
                state.created.push(rel.clone());
            }
            state.files.push(rel.clone());
        }
        if std::fs::read(&target).ok().as_deref() != Some(bytes.as_slice()) {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).ctx("Мод")?;
            }
            std::fs::write(&target, bytes).ctx(&format!("Не удалось применить мод {rel}"))?;
        }
    }
    write_json(&state_path(), &state)?;
    Ok(want.len())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModsInfo {
    pub folder: String,
    pub files: Vec<String>,
    pub rejected: Vec<String>,
    pub custom_death: Option<String>,
    pub custom_cursor: Option<String>,
    pub custom_font: Option<String>,
    pub custom_shift_lock: Option<String>,
    pub custom_emoji: Option<String>,
    /// sound slots that have the player's own file
    pub sounds: Vec<String>,
}

fn file_name(p: Option<PathBuf>) -> Option<String> {
    p.and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn mods_info() -> ModsInfo {
    let _ = std::fs::create_dir_all(mods_dir());
    let (ok, bad) = user_mods();
    ModsInfo {
        folder: mods_dir().to_string_lossy().into_owned(),
        files: ok.into_iter().map(|(r, _)| r).collect(),
        rejected: bad,
        custom_death: file_name(custom_asset("death")),
        custom_cursor: file_name(custom_asset("cursor")),
        custom_font: file_name(custom_asset("font")),
        custom_shift_lock: file_name(custom_asset("shiftlock")),
        custom_emoji: file_name(custom_asset("emoji")),
        sounds: SOUNDS.iter().filter(|(k, _)| custom_asset(&format!("snd-{k}")).is_some()).map(|(k, _)| k.to_string()).collect(),
    }
}

/// A picture the player picked or dropped, for the crop window: "base64" of its bytes.
#[tauri::command]
pub async fn mods_read_image(path: String) -> Res<String> {
    use base64::Engine;
    let src = PathBuf::from(&path);
    let ext = src.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !["png", "jpg", "jpeg", "webp", "gif", "bmp"].contains(&ext.as_str()) {
        return Err("Нужна картинка: png, jpg, webp или gif".into());
    }
    if std::fs::metadata(&src).ctx("Файл не найден")?.len() > 20 * 1024 * 1024 {
        return Err("Файл больше 20 МБ".into());
    }
    let bytes = std::fs::read(&src).ctx("Не удалось прочитать файл")?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// A cursor or shift-lock cursor cut out in the crop window (a PNG already at Roblox's size): saved and turned on.
#[tauri::command]
pub async fn mods_import_png(store: tauri::State<'_, SettingsStore>, kind: String, png: String) -> Res<ModSettings> {
    use base64::Engine;
    if kind != "cursor" && kind != "shiftlock" {
        return Err("Неизвестный вид мода".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(png.trim()).map_err(|_| "Картинка не читается")?;
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("Это не PNG-картинка".into());
    }
    let dir = assets_dir();
    std::fs::create_dir_all(&dir).ctx("Папка AniBlox")?;
    if let Some(old) = custom_asset(&kind) {
        let _ = std::fs::remove_file(old);
    }
    std::fs::write(dir.join(format!("{kind}.png")), &bytes).ctx("Не удалось скопировать файл")?;
    let mut m = store.get().mods;
    if kind == "cursor" {
        m.cursor = "custom".into();
    } else {
        m.shift_lock = "custom".into();
    }
    Ok(store.patch(serde_json::json!({ "mods": m }))?.mods)
}

/// Copies a file the player picked (sound / cursor / font) into AniBlox's assets and turns it on.
// async: file work stays off the window thread
#[tauri::command]
pub async fn mods_import(store: tauri::State<'_, SettingsStore>, kind: String, path: String) -> Res<ModSettings> {
    let src = PathBuf::from(&path);
    let ext = src.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let allowed: &[&str] = match kind.as_str() {
        "death" => &["ogg", "mp3", "wav"],
        "cursor" | "shiftlock" => &["png"],
        "font" | "emoji" => &["ttf", "otf"],
        k if k.strip_prefix("snd-").map(|s| SOUNDS.iter().any(|(x, _)| *x == s)).unwrap_or(false) => &["ogg", "mp3", "wav"],
        _ => return Err("Неизвестный вид мода".into()),
    };
    if !allowed.contains(&ext.as_str()) {
        return Err(format!("Нужен файл: {}", allowed.join(", ")));
    }
    let size = std::fs::metadata(&src).ctx("Файл не найден")?.len();
    if size > 20 * 1024 * 1024 {
        return Err("Файл больше 20 МБ".into());
    }
    if kind == "cursor" || kind == "shiftlock" {
        let bytes = std::fs::read(&src).ctx("Курсор")?;
        if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
            return Err("Это не PNG-картинка".into());
        }
        let (w, h) = (u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]), u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]));
        if w > 128 || h > 128 {
            return Err(format!("Курсор {w}×{h} слишком большой: Roblox покажет его пустым. Нужно до 128×128, лучше 64×64 с остриём в центре."));
        }
    }
    let dir = assets_dir();
    std::fs::create_dir_all(&dir).ctx("Папка AniBlox")?;
    if let Some(old) = custom_asset(&kind) {
        let _ = std::fs::remove_file(old);
    }
    std::fs::copy(&src, dir.join(format!("{kind}.{ext}"))).ctx("Не удалось скопировать файл")?;
    let mut m = store.get().mods;
    match kind.as_str() {
        "death" => m.death_sound = "custom".into(),
        "cursor" => m.cursor = "custom".into(),
        "shiftlock" => m.shift_lock = "custom".into(),
        "emoji" => m.emoji = "custom".into(),
        k if k.starts_with("snd-") => {}
        _ => m.font = "custom".into(),
    }
    Ok(store.patch(serde_json::json!({ "mods": m }))?.mods)
}

#[tauri::command]
pub fn open_mods_folder(app: AppHandle) -> Res<()> {
    let dir = mods_dir();
    std::fs::create_dir_all(dir.join("content")).ctx("Папка модов")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).ctx("Не удалось открыть папку")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_safe_files() {
        assert_eq!(clean_rel("content\\sounds\\ouch.ogg").as_deref(), Some("content/sounds/ouch.ogg"));
        assert!(clean_rel("RobloxPlayerBeta.exe").is_none());
        assert!(clean_rel("content/../RobloxPlayerBeta.dll").is_none());
        assert!(clean_rel("ExtraContent/LuaPackages/x.lua").is_none());
        assert!(clean_rel("content/avatar/x.mesh").is_none());
        assert!(clean_rel("ClientSettings/ClientAppSettings.json").is_none());
    }
}

fn emoji_cache(key: &str) -> PathBuf {
    assets_dir().join("emoji").join(format!("{key}.ttf"))
}

/// Fetches an emoji style (once) and returns the font for the preview in the launcher.
#[tauri::command]
pub async fn mods_emoji(key: String) -> Res<String> {
    use base64::Engine;
    let path = if key == "custom" {
        custom_asset("emoji").ok_or("Свой шрифт эмодзи не выбран")?
    } else {
        let (_, file) = EMOJI.iter().find(|(k, _)| *k == key).ok_or("Нет такого стиля эмодзи")?;
        let path = emoji_cache(&key);
        if !path.exists() {
            let url = format!("{EMOJI_REPO}{}", file.replace(' ', "%20"));
            let bytes = crate::deploy::http().get(url).send().await.ctx("Нет связи с GitHub")?.error_for_status().ctx("Шрифт эмодзи не скачался")?.bytes().await.ctx("Шрифт эмодзи")?;
            // a font, not an error page
            if bytes.len() < 10_000 || !(bytes.starts_with(&[0, 1, 0, 0]) || bytes.starts_with(b"OTTO") || bytes.starts_with(b"true")) {
                return Err("Скачался не шрифт — повторите позже".into());
            }
            std::fs::create_dir_all(path.parent().unwrap()).ctx("Папка AniBlox")?;
            std::fs::write(&path, &bytes).ctx("Шрифт эмодзи")?;
        }
        path
    };
    let bytes = std::fs::read(path).ctx("Шрифт эмодзи")?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Takes away the player's own file of a kind (a sound slot, emoji…).
#[tauri::command]
pub fn mods_reset(store: tauri::State<'_, SettingsStore>, kind: String) -> Res<ModSettings> {
    if !(["emoji", "font", "cursor", "shiftlock", "death"].contains(&kind.as_str()) || kind.starts_with("snd-")) {
        return Err("Неизвестный вид мода".into());
    }
    if let Some(p) = custom_asset(&kind) {
        std::fs::remove_file(p).ctx("Не удалось убрать файл")?;
    }
    // the player's file is gone: what used it goes back to Roblox's own
    let mut m = store.get().mods;
    let back = |v: &mut String| if v == "custom" { *v = "default".into() };
    match kind.as_str() {
        "emoji" => back(&mut m.emoji),
        "font" => back(&mut m.font),
        "cursor" => back(&mut m.cursor),
        "shiftlock" => back(&mut m.shift_lock),
        "death" => back(&mut m.death_sound),
        _ => {}
    }
    Ok(store.patch(serde_json::json!({ "mods": m }))?.mods)
}

/// A sound to listen to in the launcher: the player's own file, else what Roblox ships.
/// Returns "mime;base64".
#[tauri::command]
pub async fn mods_sound(store: tauri::State<'_, SettingsStore>, slot: String) -> Res<String> {
    use base64::Engine;
    let s = store.get();
    let dir = crate::deploy::installed_dir(&s);
    let guid = dir.as_ref().and_then(|d| d.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let from_client = |rel: &str| dir.as_ref().and_then(|d| original(d, &guid, rel)).map(|b| (b, rel.rsplit('.').next().unwrap_or("ogg").to_string()));
    let own = |kind: &str| custom_asset(kind).and_then(|p| Some((std::fs::read(&p).ok()?, p.extension()?.to_string_lossy().to_ascii_lowercase())));
    let found = if slot == "death" {
        match s.mods.death_sound.as_str() {
            "custom" => own("death"),
            "oof" => from_client(OOF),
            _ => from_client(DEATH),
        }
    } else {
        let (_, rel) = SOUNDS.iter().find(|(k, _)| *k == slot).ok_or("Нет такого звука")?;
        own(&format!("snd-{slot}")).or_else(|| from_client(rel))
    };
    let (bytes, ext) = found.ok_or("Звук не найден — Roblox ещё не установлен")?;
    let mime = match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "audio/ogg",
    };
    Ok(format!("{mime};{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}
