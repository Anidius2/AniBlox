//! Server browser. The public server list (players, FPS, average ping) needs no account.
//! With a signed-in account AniBlox can also ask where a server is (the join API returns its
//! address → city), and which friends are playing and where.

use crate::auth;
use crate::util::Res;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    pub playing: u32,
    pub max_players: u32,
    pub fps: f64,
    pub ping: u32,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ServerPage {
    pub servers: Vec<Server>,
    pub next: Option<String>,
}

/// One page (up to 100) of public servers. `order`: "Desc" (fullest first) or "Asc".
#[tauri::command]
pub async fn list_servers(place_id: u64, order: String, cursor: Option<String>) -> Res<ServerPage> {
    let order = if order == "Asc" { "Asc" } else { "Desc" };
    let mut url = format!("https://games.roblox.com/v1/games/{place_id}/servers/Public?limit=100&sortOrder={order}&excludeFullGames=false");
    if let Some(c) = cursor.filter(|c| !c.is_empty()) {
        url.push_str("&cursor=");
        url.push_str(&c.replace('+', "%2B").replace('/', "%2F").replace('=', "%3D"));
    }
    let v = auth::get_json(&url).await?;
    let servers = v["data"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|s| {
                    Some(Server {
                        id: s["id"].as_str()?.to_string(),
                        playing: s["playing"].as_u64().unwrap_or(0) as u32,
                        max_players: s["maxPlayers"].as_u64().unwrap_or(0) as u32,
                        fps: s["fps"].as_f64().unwrap_or(0.0),
                        ping: s["ping"].as_u64().unwrap_or(0) as u32,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(ServerPage { servers, next: v["nextPageCursor"].as_str().map(String::from) })
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub city: String,
    pub country: String,
    /// kilometres from the player (0 when unknown)
    pub km: u32,
    /// the player's ping to the server, ms (0 when unknown)
    pub ping: u32,
    /// true = measured by an actual ping, false = estimated from the distance
    pub measured: bool,
}

/// Round trip from this PC to the server's address (ICMP echo, best of two).
/// Some Roblox addresses don't answer pings; then None.
#[cfg(windows)]
fn icmp_ping(ip: &str) -> Option<u32> {
    use windows::Win32::NetworkManagement::IpHelper::{IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY};
    let addr: std::net::Ipv4Addr = ip.parse().ok()?;
    let dest = u32::from_ne_bytes(addr.octets());
    unsafe {
        let h = IcmpCreateFile().ok()?;
        let data = [0u8; 32];
        let mut reply = vec![0u8; std::mem::size_of::<ICMP_ECHO_REPLY>() + data.len() + 8];
        let mut best: Option<u32> = None;
        for _ in 0..2 {
            let n = IcmpSendEcho(h, dest, data.as_ptr() as *const _, data.len() as u16, None, reply.as_mut_ptr() as *mut _, reply.len() as u32, 700);
            if n > 0 {
                let r = &*(reply.as_ptr() as *const ICMP_ECHO_REPLY);
                if r.Status == 0 {
                    best = Some(best.map_or(r.RoundTripTime, |b: u32| b.min(r.RoundTripTime)));
                }
            }
        }
        let _ = IcmpCloseHandle(h);
        best
    }
}

#[cfg(not(windows))]
fn icmp_ping(_ip: &str) -> Option<u32> {
    None
}

/// Rough ping from distance when the server doesn't answer pings:
/// light in fibre ~200 km/ms, real routes ~2× longer, plus ~15 ms of local network.
fn estimate_ping(km: u32) -> u32 {
    (km as f64 * 2.0 * 2.0 / 200.0 + 15.0) as u32
}

fn cache() -> &'static Mutex<HashMap<String, Place>> {
    static C: OnceLock<Mutex<HashMap<String, Place>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

async fn ip_loc(ip: Option<&str>) -> Option<(String, String, f64, f64)> {
    let url = match ip {
        Some(ip) => format!("https://ipinfo.io/{ip}/json"),
        None => "https://ipinfo.io/json".to_string(),
    };
    let v: serde_json::Value = crate::deploy::http().get(url).timeout(Duration::from_secs(8)).send().await.ok()?.json().await.ok()?;
    let (lat, lon) = v["loc"].as_str()?.split_once(',')?;
    Some((v["city"].as_str().unwrap_or("").into(), v["country"].as_str().unwrap_or("").into(), lat.parse().ok()?, lon.parse().ok()?))
}

async fn me() -> Option<(f64, f64)> {
    static ME: OnceLock<Mutex<Option<(f64, f64)>>> = OnceLock::new();
    let m = ME.get_or_init(Default::default);
    if let Some(v) = *m.lock().ok()? {
        return Some(v);
    }
    let (_, _, a, b) = ip_loc(None).await?;
    *m.lock().ok()? = Some((a, b));
    Some((a, b))
}

fn km(a: (f64, f64), b: (f64, f64)) -> u32 {
    let r = 6371.0_f64;
    let (la1, lo1, la2, lo2) = (a.0.to_radians(), a.1.to_radians(), b.0.to_radians(), b.1.to_radians());
    let h = ((la2 - la1) / 2.0).sin().powi(2) + la1.cos() * la2.cos() * ((lo2 - lo1) / 2.0).sin().powi(2);
    (2.0 * r * h.sqrt().asin()) as u32
}

/// A fresh random-looking UUID for the join request.
fn attempt_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let x = t ^ ((N.fetch_add(1, Ordering::Relaxed) as u128) << 64) ^ 0x9e37_79b9_7f4a_7c15_f39c_c060_5ced_c834;
    let h = format!("{x:032x}");
    format!("{}-{}-4{}-a{}-{}", &h[0..8], &h[8..12], &h[13..16], &h[17..20], &h[20..32])
}

/// Where a server is. Needs the account: Roblox gives the address only to someone joining.
#[tauri::command]
pub async fn server_place(place_id: u64, job_id: String) -> Res<Place> {
    if let Some(p) = cache().lock().ok().and_then(|c| c.get(&job_id).cloned()) {
        return Ok(p);
    }
    let body = serde_json::json!({
        "placeId": place_id,
        "gameId": job_id,
        "gameJoinAttemptId": attempt_id(),
        "isTeleport": false,
    });
    let v = auth::post_json("https://gamejoin.roblox.com/v1/join-game-instance", &body, &[("User-Agent", "Roblox/WinInet")]).await?;
    let js = &v["joinScript"];
    let ip = js["UdmuxEndpoints"][0]["Address"].as_str().or_else(|| js["MachineAddress"].as_str()).map(String::from);
    let Some(ip) = ip else {
        let msg = v["message"].as_str().unwrap_or("сервер не ответил");
        return Err(format!("Не удалось узнать регион: {msg}"));
    };
    let (city, country, lat, lon) = ip_loc(Some(&ip)).await.ok_or("Не удалось определить город сервера")?;
    let dist = me().await.map(|m| km(m, (lat, lon))).unwrap_or(0);
    let ip2 = ip.clone();
    let measured = tokio::task::spawn_blocking(move || icmp_ping(&ip2)).await.ok().flatten();
    let (ping, measured) = match measured {
        Some(ms) => (ms.max(1), true),
        None if dist > 0 => (estimate_ping(dist), false),
        None => (0, false),
    };
    let place = Place { city, country, km: dist, ping, measured };
    if let Ok(mut c) = cache().lock() {
        c.insert(job_id, place.clone());
    }
    Ok(place)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FriendInGame {
    pub id: u64,
    pub name: String,
    pub display_name: String,
    pub avatar: String,
    pub place_id: u64,
    pub root_place_id: u64,
    pub job_id: String,
    pub game: String,
}

/// Friends who are in a game right now (as far as their privacy settings allow).
#[tauri::command]
pub async fn friends_in_game() -> Res<Vec<FriendInGame>> {
    let me = auth::get_json("https://users.roblox.com/v1/users/authenticated").await?;
    let my_id = me["id"].as_u64().ok_or("Нужно войти в аккаунт Roblox")?;
    // friend ids (the newer paged API first, the classic one as a fallback)
    let mut ids: Vec<u64> = Vec::new();
    if let Ok(v) = auth::get_json(&format!("https://friends.roblox.com/v1/users/{my_id}/friends/find?limit=50")).await {
        ids = v["PageItems"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect()).unwrap_or_default();
    }
    if ids.is_empty() {
        let v = auth::get_json(&format!("https://friends.roblox.com/v1/users/{my_id}/friends")).await?;
        ids = v["data"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect()).unwrap_or_default();
    }
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut playing = Vec::new();
    for chunk in ids.chunks(100) {
        let v = auth::post_json("https://presence.roblox.com/v1/presence/users", &serde_json::json!({ "userIds": chunk }), &[]).await?;
        for p in v["userPresences"].as_array().cloned().unwrap_or_default() {
            if p["userPresenceType"].as_u64() == Some(2) {
                playing.push((
                    p["userId"].as_u64().unwrap_or(0),
                    p["placeId"].as_u64().unwrap_or(0),
                    p["rootPlaceId"].as_u64().unwrap_or(0),
                    p["gameId"].as_str().unwrap_or("").to_string(),
                    p["lastLocation"].as_str().unwrap_or("").to_string(),
                ));
            }
        }
    }
    if playing.is_empty() {
        return Ok(Vec::new());
    }
    let uid: Vec<u64> = playing.iter().map(|p| p.0).collect();
    let names = auth::post_json("https://users.roblox.com/v1/users", &serde_json::json!({ "userIds": uid, "excludeBannedUsers": true }), &[]).await.unwrap_or_default();
    let joined = uid.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
    let heads = auth::get_json(&format!("https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds={joined}&size=150x150&format=Png&isCircular=false")).await.unwrap_or_default();
    let find = |arr: &serde_json::Value, key: &str, id: u64| -> serde_json::Value {
        arr["data"].as_array().and_then(|a| a.iter().find(|x| x[key].as_u64() == Some(id)).cloned()).unwrap_or_default()
    };
    Ok(playing
        .into_iter()
        .map(|(id, place, root, job, loc)| {
            let n = find(&names, "id", id);
            let h = find(&heads, "targetId", id);
            FriendInGame {
                id,
                name: n["name"].as_str().unwrap_or("").into(),
                display_name: n["displayName"].as_str().unwrap_or("").into(),
                avatar: h["imageUrl"].as_str().unwrap_or("").into(),
                place_id: place,
                root_place_id: root,
                job_id: job,
                game: loc,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimate() {
        // Tashkent → Frankfurt ≈ 4 300 km → ~101 ms by the formula
        assert!((90..115).contains(&estimate_ping(4300)));
    }

    #[test]
    fn distance() {
        // Tashkent → Frankfurt is about 4 300 km
        let d = km((41.31, 69.28), (50.11, 8.68));
        assert!((4100..4500).contains(&d), "{d}");
    }
}
