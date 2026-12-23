//! Avatar editor: what the signed-in account wears, its inventory, body colours, R6/R15 and
//! proportions, Roblox's own outfits — plus what Roblox doesn't have: outfits kept in AniBlox
//! without a limit, an outfit that goes on by itself when a chosen game is launched, and
//! "dress like a friend" (which of their items you own). All through Roblox's own web APIs,
//! the same ones its avatar page uses. Nothing is bought here.

use crate::auth;
use crate::util::{data_dir, read_json, write_json, Res};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

/// A full look: what to wear and how the body is.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Look {
    /// worn assets as Roblox lists them ({ id, meta? } — meta keeps layered clothing order)
    pub assets: Vec<Value>,
    /// { headColor3: "RRGGBB", torsoColor3: …, rightArmColor3, leftArmColor3, rightLegColor3, leftLegColor3 }
    pub body_colors: Value,
    /// { height, width, head, depth, proportion, bodyType }
    pub scales: Value,
    /// "R6" | "R15"
    pub avatar_type: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Worn {
    pub id: u64,
    pub name: String,
    pub type_id: u64,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Current {
    pub look: Look,
    pub worn: Vec<Worn>,
}

async fn my_id() -> Res<u64> {
    let me = auth::get_json("https://users.roblox.com/v1/users/authenticated").await?;
    me["id"].as_u64().ok_or_else(|| "Нужно войти в аккаунт Roblox".into())
}

async fn asset_icons(ids: &[u64]) -> BTreeMap<u64, String> {
    let mut out = BTreeMap::new();
    for chunk in ids.chunks(100) {
        let joined = chunk.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(v) = auth::get_json(&format!("https://thumbnails.roblox.com/v1/assets?assetIds={joined}&size=150x150&format=Png&isCircular=false&returnPolicy=PlaceHolder")).await {
            for d in v["data"].as_array().cloned().unwrap_or_default() {
                if let (Some(id), Some(url)) = (d["targetId"].as_u64(), d["imageUrl"].as_str()) {
                    out.insert(id, url.to_string());
                }
            }
        }
    }
    out
}

fn look_of(v: &Value) -> Look {
    Look {
        assets: v["assets"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|a| {
                let id = a["id"].as_u64()?;
                Some(match a.get("meta").filter(|m| !m.is_null()) {
                    Some(meta) => json!({ "id": id, "meta": meta }),
                    None => json!({ "id": id }),
                })
            })
            .collect(),
        body_colors: v["bodyColor3s"].clone(),
        scales: v["scales"].clone(),
        avatar_type: v["playerAvatarType"].as_str().unwrap_or("R15").to_string(),
    }
}

/// What the account wears now.
#[tauri::command]
pub async fn avatar_current() -> Res<Current> {
    let v = auth::get_json("https://avatar.roblox.com/v2/avatar/avatar").await?;
    let look = look_of(&v);
    let ids: Vec<u64> = v["assets"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect()).unwrap_or_default();
    let icons = asset_icons(&ids).await;
    let worn = v["assets"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| {
            let id = a["id"].as_u64()?;
            Some(Worn { id, name: a["name"].as_str().unwrap_or("").into(), type_id: a["assetType"]["id"].as_u64().unwrap_or(0), icon: icons.get(&id).cloned().unwrap_or_default() })
        })
        .collect();
    Ok(Current { look, worn })
}

/// A full-body picture of the account, redrawn after a change. Roblox draws it on its side
/// within a few seconds; this waits for the finished one.
#[tauri::command]
pub async fn avatar_image(redraw: bool) -> Res<String> {
    let me = my_id().await?;
    if redraw {
        let _ = auth::post_json("https://avatar.roblox.com/v1/avatar/redraw-thumbnail", &json!({}), &[]).await;
    }
    for i in 0..14 {
        let v = auth::get_json(&format!("https://thumbnails.roblox.com/v1/users/avatar?userIds={me}&size=420x420&format=Png&isCircular=false")).await?;
        let d = &v["data"][0];
        if d["state"].as_str() == Some("Completed") {
            if let Some(url) = d["imageUrl"].as_str() {
                return Ok(url.to_string());
            }
        }
        tokio::time::sleep(Duration::from_millis(if i < 4 { 500 } else { 1000 })).await;
    }
    Err("Roblox ещё рисует аватар — повторите через пару секунд".into())
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct InvItem {
    pub id: u64,
    pub name: String,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct InvPage {
    pub items: Vec<InvItem>,
    pub next: Option<String>,
}

/// The account's items of one asset type (100 per page).
#[tauri::command]
pub async fn avatar_inventory(type_id: u64, cursor: Option<String>) -> Res<InvPage> {
    let me = my_id().await?;
    let mut url = format!("https://inventory.roblox.com/v2/users/{me}/inventory/{type_id}?limit=100&sortOrder=Desc");
    if let Some(c) = cursor.filter(|c| !c.is_empty()) {
        url.push_str("&cursor=");
        url.push_str(&c.replace('+', "%2B").replace('/', "%2F").replace('=', "%3D"));
    }
    let v = auth::get_json(&url).await?;
    let mut items: Vec<InvItem> = v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|d| {
            let id = d["assetId"].as_u64().or_else(|| d["id"].as_u64())?;
            Some(InvItem { id, name: d["assetName"].as_str().or(d["name"].as_str()).unwrap_or("").into(), icon: String::new() })
        })
        .collect();
    // the same item can be owned several times (copies of a limited)
    let mut seen = std::collections::HashSet::new();
    items.retain(|i| seen.insert(i.id));
    let icons = asset_icons(&items.iter().map(|i| i.id).collect::<Vec<_>>()).await;
    for i in items.iter_mut() {
        i.icon = icons.get(&i.id).cloned().unwrap_or_default();
    }
    Ok(InvPage { items, next: v["nextPageCursor"].as_str().filter(|c| !c.is_empty()).map(String::from) })
}

/// Puts a look on the account. Parts left empty (null) are not touched.
/// Items no longer owned are skipped by Roblox; the rest still goes on.
pub async fn put_on(look: &Look) -> Res<()> {
    if look.avatar_type == "R6" || look.avatar_type == "R15" {
        auth::post_json("https://avatar.roblox.com/v1/avatar/set-player-avatar-type", &json!({ "playerAvatarType": look.avatar_type }), &[]).await?;
    }
    if look.scales.is_object() {
        auth::post_json("https://avatar.roblox.com/v1/avatar/set-scales", &look.scales, &[]).await?;
    }
    if look.body_colors.is_object() {
        auth::post_json("https://avatar.roblox.com/v2/avatar/set-body-colors", &look.body_colors, &[]).await?;
    }
    auth::post_json("https://avatar.roblox.com/v2/avatar/set-wearing-assets", &json!({ "assets": look.assets }), &[]).await?;
    Ok(())
}

#[tauri::command]
pub async fn avatar_apply(look: Look) -> Res<()> {
    put_on(&look).await
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RobloxOutfit {
    pub id: u64,
    pub name: String,
    pub icon: String,
}

/// The account's own outfits saved on Roblox.
#[tauri::command]
pub async fn avatar_outfits() -> Res<Vec<RobloxOutfit>> {
    let me = my_id().await?;
    let v = auth::get_json(&format!("https://avatar.roblox.com/v2/avatar/users/{me}/outfits?page=1&itemsPerPage=50&isEditable=true")).await?;
    let mut list: Vec<RobloxOutfit> = v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|o| Some(RobloxOutfit { id: o["id"].as_u64()?, name: o["name"].as_str().unwrap_or("").into(), icon: String::new() }))
        .collect();
    if !list.is_empty() {
        let joined = list.iter().map(|o| o.id.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(t) = auth::get_json(&format!("https://thumbnails.roblox.com/v1/users/outfits?userOutfitIds={joined}&size=150x150&format=Png&isCircular=false")).await {
            for d in t["data"].as_array().cloned().unwrap_or_default() {
                if let (Some(id), Some(url)) = (d["targetId"].as_u64(), d["imageUrl"].as_str()) {
                    if let Some(o) = list.iter_mut().find(|o| o.id == id) {
                        o.icon = url.to_string();
                    }
                }
            }
        }
    }
    Ok(list)
}

/// Puts one of the account's Roblox outfits on.
#[tauri::command]
pub async fn avatar_outfit_wear(id: u64) -> Res<()> {
    let v = auth::get_json(&format!("https://avatar.roblox.com/v3/outfits/{id}/details")).await?;
    put_on(&look_of(&v)).await
}

// ---------- AniBlox's own outfits ----------

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    pub id: String,
    pub name: String,
    pub look: Look,
    /// picture of the avatar at the moment it was saved
    pub image: String,
    /// unix seconds
    pub saved: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Wardrobe {
    pub saved: Vec<Saved>,
    /// place id → saved outfit id that goes on when that game is launched
    pub per_game: BTreeMap<String, String>,
    /// place id → game name (to show the binding)
    pub game_names: BTreeMap<String, String>,
}

fn wardrobe_path() -> std::path::PathBuf {
    data_dir().join("wardrobe.json")
}

fn wardrobe() -> Wardrobe {
    read_json(&wardrobe_path()).unwrap_or_default()
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[tauri::command]
pub fn avatar_wardrobe() -> Wardrobe {
    wardrobe()
}

/// Saves the look as an AniBlox outfit (no limit on how many).
#[tauri::command]
pub fn avatar_save(name: String, look: Look, image: String) -> Res<Wardrobe> {
    let mut w = wardrobe();
    let id = format!("o{}{:03}", now(), w.saved.len() % 1000);
    let name = if name.trim().is_empty() { format!("{} {}", if crate::hooks::ru() { "Образ" } else { "Outfit" }, w.saved.len() + 1) } else { name.trim().to_string() };
    w.saved.insert(0, Saved { id, name, look, image, saved: now() });
    write_json(&wardrobe_path(), &w)?;
    Ok(w)
}

#[tauri::command]
pub fn avatar_rename(id: String, name: String) -> Res<Wardrobe> {
    let mut w = wardrobe();
    if let Some(s) = w.saved.iter_mut().find(|s| s.id == id) {
        s.name = name.trim().to_string();
    }
    write_json(&wardrobe_path(), &w)?;
    Ok(w)
}

#[tauri::command]
pub fn avatar_delete(id: String) -> Res<Wardrobe> {
    let mut w = wardrobe();
    w.saved.retain(|s| s.id != id);
    w.per_game.retain(|_, v| *v != id);
    write_json(&wardrobe_path(), &w)?;
    Ok(w)
}

/// Binds (or unbinds, `outfit` = None) an outfit to a game.
#[tauri::command]
pub fn avatar_for_game(place_id: u64, game: String, outfit: Option<String>) -> Res<Wardrobe> {
    let mut w = wardrobe();
    let key = place_id.to_string();
    match outfit {
        Some(o) => {
            w.per_game.insert(key.clone(), o);
            w.game_names.insert(key, game);
        }
        None => {
            w.per_game.remove(&key);
            w.game_names.remove(&key);
        }
    }
    write_json(&wardrobe_path(), &w)?;
    Ok(w)
}

pub fn has_outfit_for(place_id: u64) -> bool {
    auth::is_signed_in() && wardrobe().per_game.contains_key(&place_id.to_string())
}

/// Before a game starts: its outfit goes on, if one is bound to it and an account is signed in.
pub async fn dress_for(place_id: u64) -> bool {
    if !auth::is_signed_in() {
        return false;
    }
    let w = wardrobe();
    let Some(id) = w.per_game.get(&place_id.to_string()) else { return false };
    let Some(s) = w.saved.iter().find(|s| &s.id == id) else { return false };
    match put_on(&s.look).await {
        Ok(()) => true,
        Err(e) => {
            crate::util::log(format!("outfit for {place_id}: {e}"));
            false
        }
    }
}

/// Which of these items the signed-in account owns (for "dress like a friend").
#[tauri::command]
pub async fn avatar_owned(asset_ids: Vec<u64>) -> Res<Vec<u64>> {
    let me = my_id().await?;
    let mut owned = Vec::new();
    for id in asset_ids.into_iter().take(40) {
        if let Ok(v) = auth::get_json(&format!("https://inventory.roblox.com/v1/users/{me}/items/Asset/{id}/is-owned")).await {
            if v.as_bool() == Some(true) {
                owned.push(id);
            }
        }
    }
    Ok(owned)
}

/// Someone's look (body colours, proportions, R6/R15 and items) for "dress like a friend".
#[tauri::command]
pub async fn avatar_of_user(user_id: u64) -> Res<Current> {
    let v = auth::get_json(&format!("https://avatar.roblox.com/v2/avatar/users/{user_id}/avatar")).await?;
    let look = look_of(&v);
    let ids: Vec<u64> = v["assets"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect()).unwrap_or_default();
    let icons = asset_icons(&ids).await;
    let worn = v["assets"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| {
            let id = a["id"].as_u64()?;
            Some(Worn { id, name: a["name"].as_str().unwrap_or("").into(), type_id: a["assetType"]["id"].as_u64().unwrap_or(0), icon: icons.get(&id).cloned().unwrap_or_default() })
        })
        .collect();
    Ok(Current { look, worn })
}
