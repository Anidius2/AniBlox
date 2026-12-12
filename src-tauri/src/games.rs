//! Game name and icon from Roblox's public web API (no account needed):
//! placeId → universeId → name + icon.

use crate::util::{Ctx, Res};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    pub place_id: u64,
    pub universe_id: u64,
    /// the game's start place (a game can have several places: lobby, matches…)
    pub root_place_id: u64,
    pub name: String,
    pub creator: String,
    pub icon: String,
}

async fn get(client: &reqwest::Client, url: String) -> Res<Value> {
    client.get(url).timeout(Duration::from_secs(8)).send().await.ctx("Roblox API")?.error_for_status().ctx("Roblox API")?.json().await.ctx("Roblox API")
}

pub async fn game_info(place_id: u64) -> Res<GameInfo> {
    let client = crate::deploy::http();
    let uni = get(&client, format!("https://apis.roblox.com/universes/v1/places/{place_id}/universe")).await?;
    let universe_id = uni["universeId"].as_u64().ok_or("Игра не найдена")?;
    let (details, icon) = tokio::join!(
        get(&client, format!("https://games.roblox.com/v1/games?universeIds={universe_id}")),
        get(&client, format!("https://thumbnails.roblox.com/v1/games/icons?universeIds={universe_id}&size=512x512&format=Png&isCircular=false")),
    );
    let d = details.unwrap_or_default();
    let g = &d["data"][0];
    Ok(GameInfo {
        place_id,
        universe_id,
        root_place_id: g["rootPlaceId"].as_u64().unwrap_or(place_id),
        name: g["name"].as_str().unwrap_or("").to_string(),
        creator: g["creator"]["name"].as_str().unwrap_or("").to_string(),
        icon: icon.ok().and_then(|i| i["data"][0]["imageUrl"].as_str().map(String::from)).unwrap_or_default(),
    })
}

/// Finds the place id in a launch link of any kind:
/// roblox://experiences/start?placeId=1818, roblox://placeId=1818,
/// roblox-player:1+launchmode:play+placelauncherurl:https%3A...%26placeId%3D1818...
pub fn place_from_link(link: &str) -> Option<u64> {
    let decoded = crate::util::percent_decode(&crate::util::percent_decode(link));
    let re = regex::Regex::new(r"(?i)placeid[=:](\d+)").ok()?;
    re.captures(&decoded)?.get(1)?.as_str().parse().ok()
}

/// The game's wide cover (the first picture on its Roblox page), for the "Let's go" panel.
#[tauri::command]
pub async fn game_thumbnail(place_id: u64) -> Res<String> {
    let client = crate::deploy::http();
    let uni = get(&client, format!("https://apis.roblox.com/universes/v1/places/{place_id}/universe")).await?;
    let universe_id = uni["universeId"].as_u64().ok_or("Игра не найдена")?;
    let v = get(&client, format!("https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds={universe_id}&countPerUniverse=1&defaults=true&size=768x432&format=Png&isCircular=false")).await?;
    v["data"][0]["thumbnails"][0]["imageUrl"].as_str().filter(|u| !u.is_empty()).map(String::from).ok_or_else(|| "У игры нет обложки".into())
}

#[tauri::command]
pub async fn get_game_info(place_id: u64) -> Res<GameInfo> {
    game_info(place_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_place() {
        assert_eq!(place_from_link("roblox://experiences/start?placeId=1818"), Some(1818));
        assert_eq!(
            place_from_link("roblox-player:1+launchmode:play+gameinfo:x+placelauncherurl:https%3A%2F%2Fwww.roblox.com%2FGame%2FPlaceLauncher.ashx%3Frequest%3DRequestGame%26placeId%3D920587237%26isPlayTogetherGame%3Dfalse+browsertrackerid:1"),
            Some(920587237)
        );
        assert_eq!(place_from_link("roblox-player:1+launchmode:app"), None);
    }
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub universe_id: u64,
    pub place_id: u64,
    pub name: String,
    pub creator: String,
    pub players: u64,
    /// share of likes, 0..100
    pub rating: u32,
    pub icon: String,
}

/// Game search by name (Roblox's public search, no account needed).
#[tauri::command]
pub async fn search_games(query: String) -> Res<Vec<SearchHit>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let client = crate::deploy::http();
    let encoded: String = q
        .bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect();
    let session = format!("{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    let v = get(&client, format!("https://apis.roblox.com/search-api/omni-search?searchQuery={encoded}&sessionId={session}&pageType=all")).await?;
    let mut hits: Vec<SearchHit> = Vec::new();
    for group in v["searchResults"].as_array().cloned().unwrap_or_default() {
        for c in group["contents"].as_array().cloned().unwrap_or_default() {
            if c["contentType"].as_str() != Some("Game") {
                continue;
            }
            let (up, down) = (c["totalUpVotes"].as_u64().unwrap_or(0), c["totalDownVotes"].as_u64().unwrap_or(0));
            hits.push(SearchHit {
                universe_id: c["universeId"].as_u64().unwrap_or(0),
                place_id: c["rootPlaceId"].as_u64().unwrap_or(0),
                name: c["name"].as_str().unwrap_or("").into(),
                creator: c["creatorName"].as_str().unwrap_or("").into(),
                players: c["playerCount"].as_u64().unwrap_or(0),
                rating: if up + down > 0 { (up * 100 / (up + down)) as u32 } else { 0 },
                icon: String::new(),
            });
        }
    }
    hits.retain(|h| h.place_id > 0);
    hits.truncate(30);
    if !hits.is_empty() {
        let ids = hits.iter().map(|h| h.universe_id.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(icons) = get(&client, format!("https://thumbnails.roblox.com/v1/games/icons?universeIds={ids}&size=150x150&format=Png&isCircular=false")).await {
            for i in icons["data"].as_array().cloned().unwrap_or_default() {
                if let (Some(id), Some(url)) = (i["targetId"].as_u64(), i["imageUrl"].as_str()) {
                    for h in hits.iter_mut().filter(|h| h.universe_id == id) {
                        h.icon = url.to_string();
                    }
                }
            }
        }
    }
    Ok(hits)
}
