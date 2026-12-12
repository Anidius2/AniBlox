//! Friends and profiles: the full friend list with who is online and where, a person's profile
//! (what Roblox shows on their page: avatar, what they wear, description, games, groups,
//! badges) and removing a friend. Everything goes through Roblox's own web APIs, as the
//! signed-in account.

use crate::auth;
use crate::util::Res;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Friend {
    pub id: u64,
    pub name: String,
    pub display_name: String,
    pub avatar: String,
    /// 0 offline, 1 online (site/app), 2 in a game, 3 in Studio
    pub status: u8,
    /// game they're in, if they don't hide it
    pub game: String,
    pub place_id: u64,
    pub root_place_id: u64,
    pub job_id: String,
}

async fn my_id() -> Res<u64> {
    let me = auth::get_json("https://users.roblox.com/v1/users/authenticated").await?;
    me["id"].as_u64().ok_or_else(|| "Нужно войти в аккаунт Roblox".into())
}

/// Headshots (or full-body pictures) of up to any number of users, 100 per request.
async fn user_pictures(ids: &[u64], kind: &str, size: &str) -> HashMap<u64, String> {
    let mut out = HashMap::new();
    for chunk in ids.chunks(100) {
        let joined = chunk.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(v) = auth::get_json(&format!("https://thumbnails.roblox.com/v1/users/{kind}?userIds={joined}&size={size}&format=Png&isCircular=false")).await {
            for d in v["data"].as_array().cloned().unwrap_or_default() {
                if let (Some(id), Some(url)) = (d["targetId"].as_u64(), d["imageUrl"].as_str()) {
                    out.insert(id, url.to_string());
                }
            }
        }
    }
    out
}

/// Presence of users: id → (status, game, placeId, rootPlaceId, jobId).
async fn presence(ids: &[u64]) -> HashMap<u64, (u8, String, u64, u64, String)> {
    let mut out = HashMap::new();
    for chunk in ids.chunks(100) {
        if let Ok(v) = auth::post_json("https://presence.roblox.com/v1/presence/users", &json!({ "userIds": chunk }), &[]).await {
            for p in v["userPresences"].as_array().cloned().unwrap_or_default() {
                let Some(id) = p["userId"].as_u64() else { continue };
                out.insert(
                    id,
                    (
                        p["userPresenceType"].as_u64().unwrap_or(0).min(3) as u8,
                        p["lastLocation"].as_str().unwrap_or("").to_string(),
                        p["placeId"].as_u64().unwrap_or(0),
                        p["rootPlaceId"].as_u64().unwrap_or(0),
                        p["gameId"].as_str().unwrap_or("").to_string(),
                    ),
                );
            }
        }
    }
    out
}

/// Every friend of the signed-in account, in a game first, then online, then the rest.
#[tauri::command]
pub async fn friends_all() -> Res<Vec<Friend>> {
    let me = my_id().await?;
    // ids, page by page (the newer API), the classic one as a fallback
    let mut ids: Vec<u64> = Vec::new();
    let mut cursor = String::new();
    for _ in 0..40 {
        let mut url = format!("https://friends.roblox.com/v1/users/{me}/friends/find?limit=50");
        if !cursor.is_empty() {
            url.push_str("&cursor=");
            url.push_str(&cursor);
        }
        let Ok(v) = auth::get_json(&url).await else { break };
        ids.extend(v["PageItems"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect::<Vec<_>>()).unwrap_or_default());
        match v["NextCursor"].as_str().or(v["nextCursor"].as_str()) {
            Some(c) if !c.is_empty() => cursor = c.replace('+', "%2B").replace('/', "%2F").replace('=', "%3D"),
            _ => break,
        }
    }
    if ids.is_empty() {
        let v = auth::get_json(&format!("https://friends.roblox.com/v1/users/{me}/friends")).await?;
        ids = v["data"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect()).unwrap_or_default();
    }
    ids.dedup();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut names: HashMap<u64, (String, String)> = HashMap::new();
    for chunk in ids.chunks(100) {
        if let Ok(v) = auth::post_json("https://users.roblox.com/v1/users", &json!({ "userIds": chunk, "excludeBannedUsers": false }), &[]).await {
            for u in v["data"].as_array().cloned().unwrap_or_default() {
                if let Some(id) = u["id"].as_u64() {
                    names.insert(id, (u["name"].as_str().unwrap_or("").into(), u["displayName"].as_str().unwrap_or("").into()));
                }
            }
        }
    }
    let (heads, pres) = tokio::join!(user_pictures(&ids, "avatar-headshot", "150x150"), presence(&ids));
    let mut list: Vec<Friend> = ids
        .iter()
        .map(|id| {
            let (name, display_name) = names.get(id).cloned().unwrap_or_default();
            let (status, game, place_id, root_place_id, job_id) = pres.get(id).cloned().unwrap_or_default();
            Friend { id: *id, name, display_name, avatar: heads.get(id).cloned().unwrap_or_default(), status, game, place_id, root_place_id, job_id }
        })
        .collect();
    let rank = |s: u8| match s {
        2 => 0,
        1 => 1,
        3 => 2,
        _ => 3,
    };
    list.sort_by(|a, b| rank(a.status).cmp(&rank(b.status)).then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase())));
    Ok(list)
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: u64,
    pub name: String,
    /// asset type ("Hat", "Shirt", "Face"…)
    pub kind: String,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileGame {
    pub place_id: u64,
    pub universe_id: u64,
    pub name: String,
    pub icon: String,
    pub visits: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileGroup {
    pub id: u64,
    pub name: String,
    pub role: String,
    pub members: u64,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Badge {
    pub name: String,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: u64,
    pub name: String,
    pub display_name: String,
    pub description: String,
    /// ISO date the account was made
    pub created: String,
    pub verified: bool,
    pub banned: bool,
    pub friends: u64,
    pub followers: u64,
    pub following: u64,
    pub avatar: String,
    pub head: String,
    pub wearing: Vec<Item>,
    pub games: Vec<ProfileGame>,
    pub groups: Vec<ProfileGroup>,
    pub badges: Vec<Badge>,
    pub past_names: Vec<String>,
    pub status: u8,
    pub game: String,
    pub place_id: u64,
    pub root_place_id: u64,
    pub job_id: String,
    /// this account and them are friends
    pub is_friend: bool,
}

async fn get(url: String) -> Value {
    auth::get_json(&url).await.unwrap_or_default()
}

fn count(v: &Value) -> u64 {
    v["count"].as_u64().unwrap_or(0)
}

/// Icons for a list of ids of one kind ("assets", "groups/icons", "games/icons").
async fn icons(path: &str, param: &str, ids: &[u64], size: &str) -> HashMap<u64, String> {
    if ids.is_empty() {
        return HashMap::new();
    }
    let joined = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
    let v = get(format!("https://thumbnails.roblox.com/v1/{path}?{param}={joined}&size={size}&format=Png&isCircular=false&returnPolicy=PlaceHolder")).await;
    v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|d| Some((d["targetId"].as_u64()?, d["imageUrl"].as_str()?.to_string())))
        .collect()
}

/// What Roblox shows on a person's page.
#[tauri::command]
pub async fn user_profile(user_id: u64) -> Res<Profile> {
    let id = user_id;
    let one = [id];
    let user_url = format!("https://users.roblox.com/v1/users/{id}");
    let (user, friends, followers, following, avatar, head, look, games, groups, badges, names) = tokio::join!(
        auth::get_json(&user_url),
        get(format!("https://friends.roblox.com/v1/users/{id}/friends/count")),
        get(format!("https://friends.roblox.com/v1/users/{id}/followers/count")),
        get(format!("https://friends.roblox.com/v1/users/{id}/followings/count")),
        user_pictures(&one, "avatar", "420x420"),
        user_pictures(&one, "avatar-headshot", "150x150"),
        get(format!("https://avatar.roblox.com/v1/users/{id}/avatar")),
        get(format!("https://games.roblox.com/v2/users/{id}/games?accessFilter=2&limit=10&sortOrder=Desc")),
        get(format!("https://groups.roblox.com/v2/users/{id}/groups/roles")),
        get(format!("https://accountinformation.roblox.com/v1/users/{id}/roblox-badges")),
        get(format!("https://users.roblox.com/v1/users/{id}/username-history?limit=10&sortOrder=Desc")),
    );
    let user = user?;

    // what they wear
    let assets: Vec<(u64, String, String)> = look["assets"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| Some((a["id"].as_u64()?, a["name"].as_str().unwrap_or("").to_string(), a["assetType"]["name"].as_str().unwrap_or("").to_string())))
        .collect();
    // their games
    let games: Vec<(u64, u64, String, u64)> = games["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|g| Some((g["rootPlace"]["id"].as_u64()?, g["id"].as_u64()?, g["name"].as_str().unwrap_or("").to_string(), g["placeVisits"].as_u64().unwrap_or(0))))
        .collect();
    let groups: Vec<(u64, String, String, u64)> = groups["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|g| Some((g["group"]["id"].as_u64()?, g["group"]["name"].as_str().unwrap_or("").to_string(), g["role"]["name"].as_str().unwrap_or("").to_string(), g["group"]["memberCount"].as_u64().unwrap_or(0))))
        .collect();

    let asset_ids: Vec<u64> = assets.iter().map(|a| a.0).collect();
    let uni_ids: Vec<u64> = games.iter().map(|g| g.1).collect();
    let group_ids: Vec<u64> = groups.iter().map(|g| g.0).collect();
    let mine = my_id().await.ok();
    let (asset_icons, game_icons, group_icons, pres, friend_ids) = tokio::join!(
        icons("assets", "assetIds", &asset_ids, "150x150"),
        icons("games/icons", "universeIds", &uni_ids, "150x150"),
        icons("groups/icons", "groupIds", &group_ids, "150x150"),
        presence(&one),
        async {
            match mine {
                Some(me) if me != id => get(format!("https://friends.roblox.com/v1/users/{me}/friends/statuses?userIds={id}")).await,
                _ => Value::Null,
            }
        }
    );
    let (status, game, place_id, root_place_id, job_id) = pres.get(&id).cloned().unwrap_or_default();
    let is_friend = friend_ids["data"][0]["status"].as_str() == Some("Friends");

    Ok(Profile {
        id,
        name: user["name"].as_str().unwrap_or("").into(),
        display_name: user["displayName"].as_str().unwrap_or("").into(),
        description: user["description"].as_str().unwrap_or("").into(),
        created: user["created"].as_str().unwrap_or("").into(),
        verified: user["hasVerifiedBadge"].as_bool().unwrap_or(false),
        banned: user["isBanned"].as_bool().unwrap_or(false),
        friends: count(&friends),
        followers: count(&followers),
        following: count(&following),
        avatar: avatar.get(&id).cloned().unwrap_or_default(),
        head: head.get(&id).cloned().unwrap_or_default(),
        wearing: assets.into_iter().map(|(id, name, kind)| Item { icon: asset_icons.get(&id).cloned().unwrap_or_default(), id, name, kind }).collect(),
        games: games
            .into_iter()
            .map(|(place_id, universe_id, name, visits)| ProfileGame { icon: game_icons.get(&universe_id).cloned().unwrap_or_default(), place_id, universe_id, name, visits })
            .collect(),
        groups: groups.into_iter().map(|(id, name, role, members)| ProfileGroup { icon: group_icons.get(&id).cloned().unwrap_or_default(), id, name, role, members }).collect(),
        badges: badges
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|b| Badge { name: b["name"].as_str().unwrap_or("").into(), icon: b["imageUrl"].as_str().unwrap_or("").into() })
            .collect(),
        past_names: names["data"].as_array().cloned().unwrap_or_default().into_iter().filter_map(|n| n["name"].as_str().map(String::from)).collect(),
        status,
        game,
        place_id,
        root_place_id,
        job_id,
        is_friend,
    })
}

/// Removes someone from the signed-in account's friends (the app asks first).
#[tauri::command]
pub async fn unfriend(user_id: u64) -> Res<()> {
    auth::post_json(&format!("https://friends.roblox.com/v1/users/{user_id}/unfriend"), &json!({}), &[]).await?;
    Ok(())
}

/// Finds any Roblox player: an exact username, a user id, or by name like Roblox's own search.
#[tauri::command]
pub async fn search_users(query: String) -> Res<Vec<Friend>> {
    let q = query.trim().trim_start_matches('@').to_string();
    if q.len() < 2 {
        return Ok(Vec::new());
    }
    let mut found: Vec<(u64, String, String)> = Vec::new();
    let mut add = |id: u64, name: String, display: String| {
        if !found.iter().any(|f| f.0 == id) {
            found.push((id, name, display));
        }
    };
    if let Ok(id) = q.parse::<u64>() {
        if let Ok(u) = auth::get_json(&format!("https://users.roblox.com/v1/users/{id}")).await {
            add(id, u["name"].as_str().unwrap_or("").into(), u["displayName"].as_str().unwrap_or("").into());
        }
    }
    let encoded: String = q.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'_' { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    let body = json!({ "usernames": [q], "excludeBannedUsers": false });
    let url = format!("https://users.roblox.com/v1/users/search?keyword={encoded}&limit=10");
    let (exact, like) = tokio::join!(auth::post_json("https://users.roblox.com/v1/usernames/users", &body, &[]), auth::get_json(&url));
    for v in [exact.ok(), like.ok()].into_iter().flatten() {
        for u in v["data"].as_array().cloned().unwrap_or_default() {
            if let Some(id) = u["id"].as_u64() {
                add(id, u["name"].as_str().unwrap_or("").into(), u["displayName"].as_str().unwrap_or("").into());
            }
        }
    }
    let ids: Vec<u64> = found.iter().map(|f| f.0).collect();
    let heads = user_pictures(&ids, "avatar-headshot", "150x150").await;
    Ok(found
        .into_iter()
        .map(|(id, name, display_name)| Friend { id, avatar: heads.get(&id).cloned().unwrap_or_default(), name, display_name, ..Default::default() })
        .collect())
}
