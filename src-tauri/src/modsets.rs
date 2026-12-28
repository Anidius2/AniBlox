//! Mod sets: the picks on the Mods page (cursor, shift-lock cursor, font, emoji, death sound,
//! character sounds) together with the player's own files for them, kept under a name and
//! switched with one click — like the flag profiles.
//!
//! What's on the Mods page right now is always the active set. Switching puts the current picks
//! and files away into the active set's folder (%LOCALAPPDATA%\AniBlox\ModSets\<id>) and lays the
//! chosen set's out. The "your own files" folder (Mods\) and the shortcut picture stay shared.

use crate::mods::assets_dir;
use crate::settings::{ModSettings, SettingsStore};
use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ModSet {
    pub id: String,
    /// empty = the first set, shown as "Main"
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ModSets {
    pub active: String,
    pub sets: Vec<ModSet>,
}

fn root() -> PathBuf {
    data_dir().join("ModSets")
}

fn index_path() -> PathBuf {
    root().join("sets.json")
}

fn set_dir(id: &str) -> PathBuf {
    root().join(id)
}

fn trash_dir(id: &str) -> PathBuf {
    root().join(".deleted").join(id)
}

fn load() -> ModSets {
    let s: ModSets = read_json(&index_path()).unwrap_or_default();
    if s.sets.is_empty() {
        // nothing made yet: what's on the Mods page is the one set there is
        return ModSets { active: "main".into(), sets: vec![ModSet { id: "main".into(), name: String::new() }] };
    }
    s
}

/// Files of the Mods page in Assets (the player's own sound, cursor, font, emoji…). Pictures for
/// the launcher (hero, splash) and the shortcut icon live there too, but aren't part of a set.
fn is_mod_file(p: &Path) -> bool {
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    p.is_file() && (["death", "cursor", "shiftlock", "font", "emoji"].contains(&stem.as_str()) || stem.starts_with("snd-"))
}

fn files_in(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| is_mod_file(p)).collect()).unwrap_or_default()
}

/// The current picks and files → the set's folder.
fn put_away(id: &str, mods: &ModSettings) -> Res<()> {
    let dir = set_dir(id);
    std::fs::create_dir_all(&dir).ctx("Папка наборов модов")?;
    for old in files_in(&dir) {
        let _ = std::fs::remove_file(old);
    }
    for f in files_in(&assets_dir()) {
        if let Some(name) = f.file_name() {
            std::fs::copy(&f, dir.join(name)).ctx("Не удалось сохранить набор модов")?;
        }
    }
    // the constructor's pictures (Assets\visual) go with the set
    let _ = std::fs::remove_dir_all(dir.join("visual"));
    copy_tree(&crate::visual::dir(), &dir.join("visual"))?;
    write_json(&dir.join("mods.json"), mods)
}

fn copy_tree(from: &Path, to: &Path) -> Res<()> {
    let Ok(rd) = std::fs::read_dir(from) else { return Ok(()) };
    std::fs::create_dir_all(to).ctx("Папка наборов модов")?;
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            copy_tree(&p, &to.join(e.file_name()))?;
        } else {
            std::fs::copy(&p, to.join(e.file_name())).ctx("Не удалось сохранить набор модов")?;
        }
    }
    Ok(())
}

/// The set's picks and files → the Mods page. A set that was never saved starts as Roblox's own.
fn lay_out(store: &SettingsStore, id: &str) -> Res<ModSettings> {
    let dir = set_dir(id);
    let assets = assets_dir();
    std::fs::create_dir_all(&assets).ctx("Папка AniBlox")?;
    for old in files_in(&assets) {
        std::fs::remove_file(&old).ctx("Не удалось сменить набор модов")?;
    }
    for f in files_in(&dir) {
        if let Some(name) = f.file_name() {
            std::fs::copy(&f, assets.join(name)).ctx("Не удалось сменить набор модов")?;
        }
    }
    let _ = std::fs::remove_dir_all(crate::visual::dir());
    copy_tree(&dir.join("visual"), &crate::visual::dir())?;
    let mods: ModSettings = read_json(&dir.join("mods.json")).unwrap_or_default();
    Ok(store.patch(serde_json::json!({ "mods": mods }))?.mods)
}

fn new_id() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("s{t:x}")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModSetsView {
    pub sets: ModSets,
    pub mods: ModSettings,
}

#[tauri::command]
pub fn modsets_get() -> ModSets {
    // sets deleted earlier and never brought back
    let _ = std::fs::remove_dir_all(root().join(".deleted"));
    load()
}

#[tauri::command]
pub async fn modsets_switch(store: tauri::State<'_, SettingsStore>, id: String) -> Res<ModSetsView> {
    let mut sets = load();
    if !sets.sets.iter().any(|s| s.id == id) {
        return Err("Нет такого набора".into());
    }
    if sets.active != id {
        put_away(&sets.active, &store.get().mods)?;
        let mods = lay_out(&store, &id)?;
        sets.active = id;
        write_json(&index_path(), &sets)?;
        return Ok(ModSetsView { sets, mods });
    }
    Ok(ModSetsView { sets, mods: store.get().mods })
}

/// A new set: clean (Roblox's own everything) or a copy of the current one. It becomes active.
#[tauri::command]
pub async fn modsets_create(store: tauri::State<'_, SettingsStore>, name: String, copy: bool) -> Res<ModSetsView> {
    let name = name.trim().chars().take(40).collect::<String>();
    if name.is_empty() {
        return Err("Нужно название".into());
    }
    let mut sets = load();
    let current = store.get().mods;
    put_away(&sets.active, &current)?;
    let id = new_id();
    if copy {
        put_away(&id, &current)?;
    } else {
        std::fs::create_dir_all(set_dir(&id)).ctx("Папка наборов модов")?;
        write_json(&set_dir(&id).join("mods.json"), &ModSettings::default())?;
    }
    let mods = lay_out(&store, &id)?;
    sets.sets.push(ModSet { id: id.clone(), name });
    sets.active = id;
    write_json(&index_path(), &sets)?;
    Ok(ModSetsView { sets, mods })
}

#[tauri::command]
pub fn modsets_rename(id: String, name: String) -> Res<ModSets> {
    let name = name.trim().chars().take(40).collect::<String>();
    if name.is_empty() {
        return Err("Нужно название".into());
    }
    let mut sets = load();
    let set = sets.sets.iter_mut().find(|s| s.id == id).ok_or("Нет такого набора")?;
    set.name = name;
    write_json(&index_path(), &sets)?;
    Ok(sets)
}

/// Deletes a set (the last one stays). Its folder is kept aside until the next start, so the
/// "Undo" of the toast can bring it back.
#[tauri::command]
pub async fn modsets_delete(store: tauri::State<'_, SettingsStore>, id: String) -> Res<ModSetsView> {
    let mut sets = load();
    if sets.sets.len() <= 1 {
        return Err("Последний набор не удаляется".into());
    }
    let pos = sets.sets.iter().position(|s| s.id == id).ok_or("Нет такого набора")?;
    let mut mods = store.get().mods;
    if sets.active == id {
        // its current state goes with it, for the undo
        put_away(&id, &mods)?;
        let next = sets.sets[if pos == 0 { 1 } else { pos - 1 }].id.clone();
        mods = lay_out(&store, &next)?;
        sets.active = next;
    }
    let from = set_dir(&id);
    if from.exists() {
        let to = trash_dir(&id);
        let _ = std::fs::remove_dir_all(&to);
        std::fs::create_dir_all(to.parent().unwrap_or(&root())).ctx("Папка наборов модов")?;
        std::fs::rename(&from, &to).ctx("Не удалось удалить набор")?;
    }
    sets.sets.remove(pos);
    write_json(&index_path(), &sets)?;
    Ok(ModSetsView { sets, mods })
}

/// The "Undo" of a delete: the set comes back where it was (not active).
#[tauri::command]
pub fn modsets_restore(set: ModSet, index: usize) -> Res<ModSets> {
    let mut sets = load();
    if sets.sets.iter().any(|s| s.id == set.id) {
        return Ok(sets);
    }
    let from = trash_dir(&set.id);
    if from.exists() {
        let _ = std::fs::remove_dir_all(set_dir(&set.id));
        std::fs::rename(&from, set_dir(&set.id)).ctx("Не удалось вернуть набор")?;
    }
    let at = index.min(sets.sets.len());
    sets.sets.insert(at, set);
    write_json(&index_path(), &sets)?;
    Ok(sets)
}
