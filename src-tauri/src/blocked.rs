//! "Someone I blocked may be on this server." Roblox's public server list doesn't name the players,
//! only gives a token per player for their avatar picture. The avatars of the people on the
//! account's own block list are compared with those pictures. Two players with the very same
//! default avatar look alike, so it is always "may be here", never a certain match.
//! Used only for this check: it never looks for anyone else's server.

use crate::auth;
use crate::util::Res;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::AppHandle;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BlockedUser {
    pub id: u64,
    pub name: String,
    pub display_name: String,
    /// the avatar picture's address, compared with the servers' players
    #[serde(skip)]
    pub head: String,
}

/// Player tokens of the servers seen in the server list (job id → tokens), filled by
/// `servers::list_servers`, so a row's check needs no second look at the list.
static TOKENS: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);

/// The block list of one account, kept for ten minutes.
static LIST: Mutex<Option<(u64, Instant, Vec<BlockedUser>)>> = Mutex::new(None);

/// Results per server: (when, who may be there).
static SEEN: Mutex<Option<HashMap<String, (Instant, Vec<BlockedUser>)>>> = Mutex::new(None);

pub fn remember_tokens(job: &str, tokens: Vec<String>) {
    if let Ok(mut t) = TOKENS.lock() {
        let m = t.get_or_insert_with(HashMap::new);
        if m.len() > 5000 {
            m.clear();
        }
        m.insert(job.to_string(), tokens);
    }
}

fn tokens_of(job: &str) -> Option<Vec<String>> {
    TOKENS.lock().ok()?.as_ref()?.get(job).cloned()
}

/// Any array of `{userId|id, name, displayName}` objects, or a plain array of ids.
fn ids_from(v: &serde_json::Value) -> Vec<(u64, String, String)> {
    let mut out = Vec::new();
    for key in ["blockedUsers", "blockedUserIds", "data", "userIds"] {
        for x in v[key].as_array().cloned().unwrap_or_default() {
            let id = x.as_u64().or_else(|| x["userId"].as_u64()).or_else(|| x["id"].as_u64());
            if let Some(id) = id {
                out.push((id, x["name"].as_str().unwrap_or("").into(), x["displayName"].as_str().unwrap_or("").into()));
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}

/// The signed-in account's block list with the avatar of each.
pub async fn list() -> Res<Vec<BlockedUser>> {
    let me = auth::account().ok_or("Нужно войти в аккаунт Roblox")?.id;
    if let Some((who, at, l)) = LIST.lock().ok().and_then(|g| g.clone()) {
        if who == me && at.elapsed() < Duration::from_secs(600) {
            return Ok(l);
        }
    }
    // the detailed list (with names); the newer blocking API as a fallback
    let mut ids = match auth::get_json("https://accountsettings.roblox.com/v1/users/get-detailed-blocked-users").await {
        Ok(v) => ids_from(&v),
        Err(_) => Vec::new(),
    };
    if ids.is_empty() {
        if let Ok(v) = auth::get_json("https://apis.roblox.com/user-blocking-api/v1/users/get-blocked-users").await {
            ids = ids_from(&v);
        }
    }
    let mut out: Vec<BlockedUser> = Vec::new();
    for chunk in ids.chunks(100) {
        let joined = chunk.iter().map(|x| x.0.to_string()).collect::<Vec<_>>().join(",");
        let heads = auth::get_json(&format!("https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds={joined}&size=150x150&format=Png&isCircular=false")).await.unwrap_or_default();
        // names for the ones the list gave without them
        let need: Vec<u64> = chunk.iter().filter(|x| x.1.is_empty()).map(|x| x.0).collect();
        let names = if need.is_empty() {
            serde_json::Value::Null
        } else {
            auth::post_json("https://users.roblox.com/v1/users", &serde_json::json!({ "userIds": need, "excludeBannedUsers": false }), &[]).await.unwrap_or_default()
        };
        for (id, name, display) in chunk {
            let head = heads["data"].as_array().and_then(|a| a.iter().find(|h| h["targetId"].as_u64() == Some(*id))).and_then(|h| h["imageUrl"].as_str()).unwrap_or("").to_string();
            let n = names["data"].as_array().and_then(|a| a.iter().find(|x| x["id"].as_u64() == Some(*id))).cloned().unwrap_or_default();
            out.push(BlockedUser {
                id: *id,
                name: if name.is_empty() { n["name"].as_str().unwrap_or("").into() } else { name.clone() },
                display_name: if display.is_empty() { n["displayName"].as_str().unwrap_or("").into() } else { display.clone() },
                head,
            });
        }
    }
    if let Ok(mut g) = LIST.lock() {
        *g = Some((me, Instant::now(), out.clone()));
    }
    Ok(out)
}

/// The avatar picture addresses of a server's players (same size and format as the block list's).
async fn pictures(tokens: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for chunk in tokens.chunks(100) {
        let body: Vec<serde_json::Value> = chunk
            .iter()
            .enumerate()
            .map(|(i, t)| serde_json::json!({ "requestId": format!("0:{t}:AvatarHeadshot:150x150:png:regular"), "token": t, "type": "AvatarHeadShot", "size": "150x150", "format": "png", "isCircular": false, "targetId": 0, "alias": i.to_string() }))
            .collect();
        if let Ok(v) = auth::post_json("https://thumbnails.roblox.com/v1/batch", &serde_json::Value::Array(body), &[]).await {
            for x in v["data"].as_array().cloned().unwrap_or_default() {
                if let Some(u) = x["imageUrl"].as_str() {
                    out.push(u.to_string());
                }
            }
        }
    }
    out
}

/// Who of the block list may be among these players.
async fn match_tokens(tokens: &[String]) -> Res<Vec<BlockedUser>> {
    let list = list().await?;
    let wanted: Vec<&BlockedUser> = list.iter().filter(|b| !b.head.is_empty()).collect();
    if wanted.is_empty() || tokens.is_empty() {
        return Ok(Vec::new());
    }
    let pics = pictures(tokens).await;
    Ok(wanted.into_iter().filter(|b| pics.iter().any(|p| *p == b.head)).cloned().collect())
}

/// How many people are on the block list (0 → the server list skips the check entirely).
#[tauri::command]
pub async fn blocked_count() -> Res<usize> {
    if !auth::is_signed_in() {
        return Ok(0);
    }
    Ok(list().await?.iter().filter(|b| !b.head.is_empty()).count())
}

/// Blocked people who may be on a server from the server list.
#[tauri::command]
pub async fn server_blocked(job_id: String) -> Res<Vec<BlockedUser>> {
    if let Some((at, hits)) = SEEN.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&job_id).cloned())) {
        if at.elapsed() < Duration::from_secs(120) {
            return Ok(hits);
        }
    }
    let Some(tokens) = tokens_of(&job_id) else { return Ok(Vec::new()) };
    let hits = match_tokens(&tokens).await?;
    if let Ok(mut g) = SEEN.lock() {
        g.get_or_insert_with(HashMap::new).insert(job_id, (Instant::now(), hits.clone()));
    }
    Ok(hits)
}

/// After joining a server: looks for it in the public list (the first pages) and, if a blocked
/// person may be there, says so in a pop-up. Quietly does nothing for private servers, servers it
/// can't find and accounts with an empty block list.
pub fn check_joined(app: &AppHandle, place_id: u64, job_id: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if place_id == 0 || job_id.is_empty() || !auth::is_signed_in() {
            return;
        }
        // the player list on the server settles a little after joining
        tokio::time::sleep(Duration::from_secs(8)).await;
        if list().await.map(|l| l.iter().all(|b| b.head.is_empty())).unwrap_or(true) {
            return;
        }
        let mut tokens = None;
        let mut cursor: Option<String> = None;
        for _ in 0..10 {
            let Ok(page) = crate::servers::list_servers(place_id, "Desc".into(), cursor.clone()).await else { break };
            if let Some(t) = tokens_of(&job_id).filter(|_| page.servers.iter().any(|s| s.id == job_id)) {
                tokens = Some(t);
                break;
            }
            match page.next {
                Some(n) => cursor = Some(n),
                None => break,
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        let Some(tokens) = tokens else { return };
        let Ok(hits) = match_tokens(&tokens).await else { return };
        if hits.is_empty() {
            return;
        }
        // still on that server?
        use tauri::Manager;
        if app.state::<crate::activity::ActivityHub>().session().job_id != job_id {
            return;
        }
        let names = hits.iter().map(|b| if b.display_name.is_empty() { b.name.clone() } else { b.display_name.clone() }).collect::<Vec<_>>().join(", ");
        let text = if app.state::<crate::settings::SettingsStore>().get().is_ru() { format!("Возможно, на сервере заблокированный: {names}") } else { format!("Someone you blocked may be on this server: {names}") };
        crate::notify::info(&app, text);
    });
}
