//! Fast Flag profiles. Roblox reads ClientSettings\ClientAppSettings.json from the version
//! folder; since the folder is replaced on every update, AniBlox writes the file again before
//! each launch from the active profile. Since 30.09.2025 Roblox ignores flags that aren't on its
//! allowlist — the interface marks them, nothing here forbids saving them.

use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct FlagStore {
    pub active: String,
    pub profiles: BTreeMap<String, Map<String, Value>>,
    /// games that always start with their own profile, whatever is active
    pub games: Vec<GameBinding>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GameBinding {
    pub profile: String,
    pub universe_id: u64,
    pub place_id: u64,
    pub name: String,
    pub icon: String,
}

impl Default for FlagStore {
    fn default() -> Self {
        let mut profiles = BTreeMap::new();
        profiles.insert("Default".to_string(), Map::new());
        Self { active: "Default".into(), profiles, games: Vec::new() }
    }
}

fn path() -> PathBuf {
    data_dir().join("fflags.json")
}

pub fn load() -> FlagStore {
    let mut s: FlagStore = read_json(&path()).unwrap_or_default();
    if s.profiles.is_empty() {
        s = FlagStore::default();
    }
    if !s.profiles.contains_key(&s.active) {
        s.active = s.profiles.keys().next().cloned().unwrap_or_default();
    }
    let profiles = s.profiles.clone();
    s.games.retain(|g| profiles.contains_key(&g.profile));
    s
}

/// The profile a launch uses: the game's own one if it has it, otherwise the active one.
pub fn profile_for(store: &FlagStore, universe_id: Option<u64>) -> String {
    universe_id
        .filter(|u| *u > 0)
        .and_then(|u| store.games.iter().find(|g| g.universe_id == u))
        .map(|g| g.profile.clone())
        .unwrap_or_else(|| store.active.clone())
}

/// Whether any game has its own profile (only then a launch looks up which game it is).
pub fn has_game_profiles() -> bool {
    !load().games.is_empty()
}

/// Writes the profile for this game (or the active one) into the version folder Roblox will start from.
pub fn apply(version_dir: &Path, universe_id: Option<u64>) -> Res<String> {
    let store = load();
    let name = profile_for(&store, universe_id);
    let flags = store.profiles.get(&name).cloned().unwrap_or_default();
    let dir = version_dir.join("ClientSettings");
    std::fs::create_dir_all(&dir).ctx("Папка ClientSettings")?;
    let text = serde_json::to_string_pretty(&Value::Object(flags.clone())).ctx("Fast Flags")?;
    std::fs::write(dir.join("ClientAppSettings.json"), text).ctx("Не удалось записать Fast Flags")?;
    Ok(name)
}

/// Makes `name` the active profile (tray menu).
pub fn set_active(name: &str) -> Res<()> {
    let mut s = load();
    if !s.profiles.contains_key(name) {
        return Err("Такого профиля нет".into());
    }
    s.active = name.to_string();
    write_json(&path(), &s)
}

#[tauri::command]
pub fn fflags_get() -> FlagStore {
    load()
}

#[tauri::command]
pub fn fflags_save(store: FlagStore) -> Res<FlagStore> {
    for (name, flags) in &store.profiles {
        if name.trim().is_empty() {
            return Err("У профиля должно быть имя".into());
        }
        for key in flags.keys() {
            if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Err(format!("Неверное имя флага: «{key}»"));
            }
        }
    }
    let mut store = store;
    let profiles = store.profiles.clone();
    store.games.retain(|g| profiles.contains_key(&g.profile));
    // one profile per game
    let mut seen = std::collections::HashSet::new();
    store.games.retain(|g| seen.insert(g.universe_id));
    write_json(&path(), &store)?;
    Ok(load())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_profile_wins_over_active() {
        let mut s = FlagStore::default();
        s.profiles.insert("AOT".into(), Map::new());
        s.games.push(GameBinding { profile: "AOT".into(), universe_id: 42, ..Default::default() });
        assert_eq!(profile_for(&s, Some(42)), "AOT");
        assert_eq!(profile_for(&s, Some(7)), "Default");
        assert_eq!(profile_for(&s, None), "Default");
        assert_eq!(profile_for(&s, Some(0)), "Default");
    }
}
