//! "A favourite game got an update": every 15 minutes AniBlox asks Roblox's public games API when
//! each favourite game was last changed (the "updated" date of its universe). When the date moves
//! on, a pop-up says so. Big games publish small fixes often, so one game is told about at most
//! once every 12 hours; the date is still followed in between.

use crate::notify::GameNote;
use crate::settings::SettingsStore;
use crate::util::{data_dir, read_json, write_json};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const EVERY: Duration = Duration::from_secs(15 * 60);
const QUIET: u64 = 12 * 3600;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct Seen {
    universe_id: u64,
    /// the "updated" date as Roblox gives it (ISO 8601)
    updated: String,
    /// when a pop-up was last shown for it (unix seconds)
    told_at: u64,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn path() -> std::path::PathBuf {
    data_dir().join("game-updates.json")
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            check(&app).await;
            tokio::time::sleep(EVERY).await;
        }
    });
}

async fn check(app: &AppHandle) {
    let s = app.state::<SettingsStore>().get();
    if s.favorites.is_empty() {
        return;
    }
    // place → what was seen; games no longer favourite are forgotten
    let mut seen: BTreeMap<u64, Seen> = read_json(&path()).unwrap_or_default();
    seen.retain(|place, _| s.favorites.iter().any(|f| f.place_id == *place));
    let client = crate::deploy::http();

    for f in &s.favorites {
        let e = seen.entry(f.place_id).or_default();
        if e.universe_id == 0 {
            let url = format!("https://apis.roblox.com/universes/v1/places/{}/universe", f.place_id);
            if let Ok(v) = get(&client, url).await {
                e.universe_id = v["universeId"].as_u64().unwrap_or(0);
            }
        }
    }

    let ids: Vec<String> = seen.values().filter(|e| e.universe_id > 0).map(|e| e.universe_id.to_string()).collect();
    // the API takes up to 50 at a time
    for chunk in ids.chunks(50) {
        let url = format!("https://games.roblox.com/v1/games?universeIds={}", chunk.join(","));
        let Ok(v) = get(&client, url).await else { continue };
        for g in v["data"].as_array().into_iter().flatten() {
            let (Some(uid), Some(updated)) = (g["id"].as_u64(), g["updated"].as_str()) else { continue };
            for (place, e) in seen.iter_mut().filter(|(_, e)| e.universe_id == uid) {
                let first = e.updated.is_empty();
                // the date only ever moves on: any change is a new version
                let newer = !first && updated != e.updated;
                e.updated = updated.to_string();
                if newer && now_secs().saturating_sub(e.told_at) >= QUIET {
                    e.told_at = now_secs();
                    let fav = s.favorites.iter().find(|f| f.place_id == *place);
                    let name = g["name"].as_str().map(String::from).or_else(|| fav.map(|f| f.name.clone())).unwrap_or_default();
                    let icon = fav.map(|f| f.icon.clone()).unwrap_or_default();
                    crate::notify::game_updated(app, GameNote { place_id: *place, name, icon });
                }
            }
        }
    }
    let _ = write_json(&path(), &seen);
}

async fn get(client: &reqwest::Client, url: String) -> Result<serde_json::Value, reqwest::Error> {
    client.get(url).timeout(Duration::from_secs(10)).send().await?.error_for_status()?.json().await
}
