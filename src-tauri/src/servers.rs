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
                    let id = s["id"].as_str()?.to_string();
                    // the players' avatar tokens, for the "someone you blocked" check
                    let tokens: Vec<String> = s["playerTokens"].as_array().map(|t| t.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
                    crate::blocked::remember_tokens(&id, tokens);
                    Some(Server {
                        id,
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

/// When a server started and which version of the place it runs — from RoValra's public server
/// tracker (apis.rovalra.com, the same source Fishstrap and Froststrap use). Servers it hasn't
/// seen are left out. Up to 50 servers per request.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ServerAge {
    pub id: String,
    /// ISO 8601, UTC
    pub first_seen: String,
    pub version: u64,
}

#[tauri::command]
pub async fn server_ages(place_id: u64, ids: Vec<String>) -> Res<Vec<ServerAge>> {
    let client = crate::deploy::http();
    let ids: Vec<String> = ids.into_iter().filter(|i| !i.is_empty() && i.chars().all(|c| c.is_ascii_hexdigit() || c == '-')).collect();
    // a few requests at most (50 servers each), one after another: gentle on RoValra
    let mut out = Vec::new();
    for chunk in ids.chunks(50) {
        let url = format!("https://apis.rovalra.com/v1/servers/details?place_id={place_id}&server_ids={}", chunk.join(","));
        let Ok(r) = client.get(url).timeout(std::time::Duration::from_secs(8)).send().await else { continue };
        let Ok(v) = r.json::<serde_json::Value>().await else { continue };
        for s in v["servers"].as_array().into_iter().flatten() {
            if let (Some(id), Some(seen)) = (s["server_id"].as_str(), s["first_seen"].as_str()) {
                out.push(ServerAge { id: id.to_string(), first_seen: seen.to_string(), version: s["place_version"].as_u64().unwrap_or(0) });
            }
        }
    }
    Ok(out)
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

/// Round trip from this PC to the server's address (ICMP echo).
/// One probe with a short timeout; a second one only if the first answered (best of two).
/// Many Roblox addresses don't answer pings at all; then None.
#[cfg(windows)]
pub(crate) fn icmp_ping(ip: &str) -> Option<u32> {
    use windows::Win32::NetworkManagement::IpHelper::{IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY};
    let addr: std::net::Ipv4Addr = ip.parse().ok()?;
    let dest = u32::from_ne_bytes(addr.octets());
    unsafe {
        let h = IcmpCreateFile().ok()?;
        let data = [0u8; 32];
        let mut reply = vec![0u8; std::mem::size_of::<ICMP_ECHO_REPLY>() + data.len() + 8];
        let mut best: Option<u32> = None;
        for timeout in [900u32, 600] {
            let n = IcmpSendEcho(h, dest, data.as_ptr() as *const _, data.len() as u16, None, reply.as_mut_ptr() as *mut _, reply.len() as u32, timeout);
            let r = &*(reply.as_ptr() as *const ICMP_ECHO_REPLY);
            if n > 0 && r.Status == 0 {
                best = Some(best.map_or(r.RoundTripTime, |b: u32| b.min(r.RoundTripTime)));
            } else if best.is_none() {
                break; // silent address: don't wait a second time
            }
        }
        let _ = IcmpCloseHandle(h);
        best
    }
}

#[cfg(not(windows))]
pub(crate) fn icmp_ping(_ip: &str) -> Option<u32> {
    None
}

/// Rough ping from distance when the server doesn't answer pings:
/// light in fibre ~200 km/ms, real routes ~2× longer, plus ~15 ms of local network.
fn estimate_ping(km: u32) -> u32 {
    (km as f64 * 2.0 * 2.0 / 200.0 + 15.0) as u32
}

/// Rough ping to a server by distance, for servers that don't answer pings.
pub(crate) async fn rough_ping(ip: &str) -> Option<u32> {
    let (geo, mine) = tokio::join!(server_geo(ip), me());
    let g = geo?;
    let d = km(mine?, (g.lat, g.lon));
    (d > 0).then(|| estimate_ping(d))
}

/// Answers per server (job id) for this run of the app.
fn cache() -> &'static Mutex<HashMap<String, Place>> {
    static C: OnceLock<Mutex<HashMap<String, Place>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// The /24 network of an address. Servers in one /24 sit in one data centre,
/// so its city is looked up once and its ping answer is shared.
fn subnet(ip: &str) -> String {
    ip.rsplit_once('.').map(|(a, _)| a.to_string()).unwrap_or_else(|| ip.to_string())
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
struct Geo {
    city: String,
    country: String,
    lat: f64,
    lon: f64,
}

/// City of each data-centre network, kept on disk: Roblox data centres don't move,
/// so after the first visit locations appear instantly.
fn geo_cache() -> &'static Mutex<HashMap<String, Geo>> {
    static C: OnceLock<Mutex<HashMap<String, Geo>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(crate::util::read_json(&geo_path()).unwrap_or_default()))
}

fn geo_path() -> std::path::PathBuf {
    crate::util::data_dir().join("server-geo.json")
}

/// Networks that didn't answer a ping this run: their servers skip straight to the estimate.
fn silent() -> &'static Mutex<std::collections::HashSet<String>> {
    static S: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

async fn fetch_json(url: &str) -> Option<serde_json::Value> {
    crate::deploy::http().get(url).timeout(Duration::from_secs(5)).send().await.ok()?.error_for_status().ok()?.json().await.ok()
}

/// City, country and coordinates of an address (or of this PC when `ip` is None).
/// ipinfo.io first; ipwho.is if ipinfo refuses (it limits free requests).
async fn ip_loc(ip: Option<&str>) -> Option<Geo> {
    let a = match ip {
        Some(ip) => format!("https://ipinfo.io/{ip}/json"),
        None => "https://ipinfo.io/json".to_string(),
    };
    if let Some(v) = fetch_json(&a).await {
        if let Some((lat, lon)) = v["loc"].as_str().and_then(|l| l.split_once(',')) {
            if let (Ok(lat), Ok(lon)) = (lat.parse(), lon.parse()) {
                return Some(Geo { city: v["city"].as_str().unwrap_or("").into(), country: v["country"].as_str().unwrap_or("").into(), lat, lon });
            }
        }
    }
    let b = format!("https://ipwho.is/{}", ip.unwrap_or(""));
    let v = fetch_json(&b).await?;
    if v["success"].as_bool() == Some(false) {
        return None;
    }
    Some(Geo {
        city: v["city"].as_str().unwrap_or("").into(),
        country: v["country_code"].as_str().unwrap_or("").into(),
        lat: v["latitude"].as_f64()?,
        lon: v["longitude"].as_f64()?,
    })
}

/// Location of a server address, from the disk cache when its network is known.
async fn server_geo(ip: &str) -> Option<Geo> {
    let net = subnet(ip);
    if let Some(g) = geo_cache().lock().ok().and_then(|c| c.get(&net).cloned()) {
        return Some(g);
    }
    let g = ip_loc(Some(ip)).await?;
    if let Ok(mut c) = geo_cache().lock() {
        c.insert(net, g.clone());
        let _ = crate::util::write_json(&geo_path(), &*c);
    }
    Some(g)
}

/// This PC's location, looked up once per run (a lookup in flight is shared, not repeated).
async fn me() -> Option<(f64, f64)> {
    static ME: tokio::sync::OnceCell<Option<(f64, f64)>> = tokio::sync::OnceCell::const_new();
    *ME.get_or_init(|| async { ip_loc(None).await.map(|g| (g.lat, g.lon)) }).await
}

/// Starts finding this PC's location early, so the first server row doesn't wait for it.
#[tauri::command]
pub async fn servers_warmup() {
    let _ = me().await;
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
    // city, this PC's location and the ping all at once
    let net = subnet(&ip);
    let skip_ping = silent().lock().map(|s| s.contains(&net)).unwrap_or(false);
    let ip2 = ip.clone();
    let (geo, mine, measured) = tokio::join!(server_geo(&ip), me(), async move {
        if skip_ping {
            None
        } else {
            tokio::task::spawn_blocking(move || icmp_ping(&ip2)).await.ok().flatten()
        }
    });
    if measured.is_none() && !skip_ping {
        if let Ok(mut s) = silent().lock() {
            s.insert(net);
        }
    }
    let Geo { city, country, lat, lon } = geo.ok_or("Не удалось определить город сервера")?;
    let dist = mine.map(|m| km(m, (lat, lon))).unwrap_or(0);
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
    fn subnets() {
        assert_eq!(subnet("128.116.5.27"), "128.116.5");
    }

    #[test]
    fn distance() {
        // Tashkent → Frankfurt is about 4 300 km
        let d = km((41.31, 69.28), (50.11, 8.68));
        assert!((4100..4500).contains(&d), "{d}");
    }
}

/// Servers of a place that have friends in them, with which friends (if Roblox says).
/// Two sources: friends' presence (when they don't hide it) and Roblox's own list of
/// servers with friends (works even when presence is hidden).
async fn friend_servers(place_id: u64) -> Vec<(String, Vec<u64>)> {
    let mut out: Vec<(String, Vec<u64>)> = Vec::new();
    let mut add = |job: String, id: Option<u64>| {
        if job.is_empty() {
            return;
        }
        match out.iter_mut().find(|(j, _)| *j == job) {
            Some((_, ids)) => ids.extend(id),
            None => out.push((job, id.into_iter().collect())),
        }
    };
    if !auth::is_signed_in() {
        return out;
    }
    let url = format!("https://games.roblox.com/v1/games/{place_id}/servers/Friend?limit=100");
    let (presence, listed) = tokio::join!(friends_in_game(), auth::get_json(&url));
    for f in presence.unwrap_or_default() {
        if f.place_id == place_id || f.root_place_id == place_id {
            add(f.job_id, Some(f.id));
        }
    }
    for s in listed.ok().and_then(|v| v["data"].as_array().cloned()).unwrap_or_default() {
        let job = s["id"].as_str().unwrap_or("").to_string();
        let ids: Vec<u64> = s["players"].as_array().map(|a| a.iter().filter_map(|p| p["id"].as_u64()).collect()).unwrap_or_default();
        if ids.is_empty() {
            add(job, None);
        } else {
            for id in ids {
                add(job.clone(), Some(id));
            }
        }
    }
    out
}

/// A random public server with free places for "Random server" / "Another server" / "Play".
/// Servers with friends are skipped unless every friend there is one the player allowed
/// (`allowed`); a server whose friends Roblox doesn't name is skipped too.
/// Ok(None): the game has no open public servers at all (a plain launch makes a new one).
pub async fn pick(place_id: u64, exclude: Option<&str>, allowed: &[u64]) -> Res<Option<String>> {
    let (page, friends) = tokio::join!(list_servers(place_id, "Desc".into(), None), friend_servers(place_id));
    let page = page?;
    let avoid: Vec<&str> = friends
        .iter()
        .filter(|(_, ids)| ids.is_empty() || ids.iter().any(|id| !allowed.contains(id)))
        .map(|(j, _)| j.as_str())
        .collect();
    let open: Vec<&Server> = page.servers.iter().filter(|s| Some(s.id.as_str()) != exclude && s.playing < s.max_players).collect();
    if open.is_empty() {
        return Ok(None);
    }
    let free: Vec<&Server> = open.iter().copied().filter(|s| !avoid.contains(&s.id.as_str())).collect();
    if free.is_empty() {
        return Err("Все свободные серверы — с друзьями. Разрешить попадание к другу можно через правый клик по нему".into());
    }
    // people in it, but some room left
    let lively: Vec<&Server> = free.iter().copied().filter(|s| s.playing > 0 && s.playing + 2 <= s.max_players).collect();
    let pool = if lively.is_empty() { &free } else { &lively };
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos() as usize).unwrap_or(0);
    Ok(Some(pool[n % pool.len()].id.clone()))
}

#[tauri::command]
pub async fn pick_server(place_id: u64, exclude: Option<String>, store: tauri::State<'_, crate::settings::SettingsStore>) -> Res<Option<String>> {
    let allowed = store.get().join_friends;
    pick(place_id, exclude.as_deref(), &allowed).await
}
