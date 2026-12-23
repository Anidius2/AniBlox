//! Roblox's own settings file (%LOCALAPPDATA%\Roblox\GlobalBasicSettings_13.xml): graphics level,
//! volume, FPS cap, fullscreen, sensitivity — edited from AniBlox without starting the game.
//! Only values that already exist in the file are changed; nothing new is added. Roblox writes
//! this file when it closes, so editing works only while Roblox is closed.

use crate::util::{local_appdata, Ctx, Res};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// (setting, XML tag kind)
const FIELDS: &[(&str, &str)] = &[
    ("SavedQualityLevel", "token"),
    ("MasterVolume", "float"),
    ("FramerateCap", "int"),
    ("Fullscreen", "bool"),
    ("MouseSensitivity", "float"),
];

fn path() -> PathBuf {
    local_appdata().join("Roblox").join("GlobalBasicSettings_13.xml")
}

fn re(name: &str, kind: &str) -> Regex {
    Regex::new(&format!(r#"(<{kind} name="{name}">)([^<]*)(</{kind}>)"#)).expect("regex")
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RobloxSettings {
    pub found: bool,
    pub quality: Option<i64>,
    pub volume: Option<f64>,
    pub fps_cap: Option<i64>,
    pub fullscreen: Option<bool>,
    pub sensitivity: Option<f64>,
}

pub fn parse(xml: &str) -> RobloxSettings {
    let get = |name: &str, kind: &str| re(name, kind).captures(xml).map(|c| c[2].trim().to_string());
    RobloxSettings {
        found: true,
        quality: get("SavedQualityLevel", "token").and_then(|v| v.parse().ok()),
        volume: get("MasterVolume", "float").and_then(|v| v.parse().ok()),
        fps_cap: get("FramerateCap", "int").and_then(|v| v.parse().ok()),
        fullscreen: get("Fullscreen", "bool").map(|v| v == "true"),
        sensitivity: get("MouseSensitivity", "float").and_then(|v| v.parse().ok()),
    }
}

pub fn apply(xml: &str, s: &RobloxSettings) -> String {
    let mut out = xml.to_string();
    let mut set = |name: &str, value: Option<String>| {
        let Some(v) = value else { return };
        let kind = FIELDS.iter().find(|(n, _)| *n == name).map(|(_, k)| *k).unwrap_or("int");
        out = re(name, kind).replace(&out, |c: &regex::Captures| format!("{}{}{}", &c[1], v, &c[3])).into_owned();
    };
    set("SavedQualityLevel", s.quality.map(|q| q.clamp(0, 10).to_string()));
    set("MasterVolume", s.volume.map(|v| format!("{:.2}", v.clamp(0.0, 1.0))));
    set("FramerateCap", s.fps_cap.map(|f| f.clamp(-1, 1000).to_string()));
    set("Fullscreen", s.fullscreen.map(|b| b.to_string()));
    set("MouseSensitivity", s.sensitivity.map(|v| format!("{:.4}", v.clamp(0.01, 10.0))));
    out
}

#[tauri::command]
pub fn roblox_settings_get() -> RobloxSettings {
    match std::fs::read_to_string(path()) {
        Ok(xml) => parse(&xml),
        Err(_) => RobloxSettings::default(),
    }
}

#[tauri::command]
pub fn roblox_settings_set(settings: RobloxSettings) -> Res<RobloxSettings> {
    if crate::procs::roblox_running() {
        return Err("Закройте Roblox: он перезапишет эти настройки при выходе".into());
    }
    let p = path();
    let xml = std::fs::read_to_string(&p).ctx("Файл настроек Roblox не найден — запустите игру хотя бы раз")?;
    let backup = p.with_extension("xml.aniblox.bak");
    if !backup.exists() {
        let _ = std::fs::write(&backup, &xml);
    }
    let next = apply(&xml, &settings);
    std::fs::write(&p, &next).ctx("Не удалось сохранить настройки Roblox")?;
    Ok(parse(&next))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edits_only_existing() {
        let xml = r#"<Item class="UserGameSettings"><Properties><token name="SavedQualityLevel">0</token><float name="MasterVolume">0.5</float><int name="FramerateCap">60</int></Properties></Item>"#;
        let s = parse(xml);
        assert_eq!(s.quality, Some(0));
        assert_eq!(s.fullscreen, None);
        let out = apply(xml, &RobloxSettings { quality: Some(3), volume: Some(0.8), fps_cap: Some(144), fullscreen: Some(true), ..Default::default() });
        assert!(out.contains(r#"<token name="SavedQualityLevel">3</token>"#));
        assert!(out.contains(r#"<int name="FramerateCap">144</int>"#));
        assert!(!out.contains("Fullscreen"));
    }
}
