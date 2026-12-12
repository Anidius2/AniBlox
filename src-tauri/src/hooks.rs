//! Discord notifications through the player's own webhook.
//!
//! Two ways to run:
//! - from AniBlox (while it runs): friends who start playing, and the player's own sessions;
//! - from the player's own Cloudflare account ("cloud"), also when the PC is off: friends
//!   (only if the player chooses to give the cloud their sign-in), watched players and games.
//!
//! The sign-in sent to the cloud is encrypted here with AES-256-GCM. The ciphertext goes to the
//! cloud's storage, the key to its separate secrets (which Cloudflare never shows again); a fresh
//! key is made every time it's sent. Nothing goes to any server of AniBlox's — there is none.

use crate::util::{data_dir, read_json, write_json, Res};
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const CF: &str = "https://api.cloudflare.com/client/v4";
const SCRIPT: &str = "aniblox-cloud";
const WORKER_JS: &str = include_str!("cloud_worker.js");

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Events {
    /// a friend (or watched player) started playing
    pub game: bool,
    /// came online (cloud only)
    pub online: bool,
    /// my own game sessions (AniBlox only)
    pub session: bool,
    /// a watched game was updated (cloud only)
    pub update: bool,
    /// a watched game passed its player count (cloud only)
    pub players: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Person {
    pub id: u64,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WatchedGame {
    pub universe_id: u64,
    pub place_id: u64,
    pub name: String,
    /// "more than N players" mark; 0 = off
    pub players: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Cloud {
    pub account_id: String,
    pub namespace_id: String,
    /// Cloudflare token, DPAPI-encrypted (base64)
    pub token: String,
    /// the player gave the cloud their sign-in (friends work with the PC off)
    pub with_signin: bool,
    /// fingerprint of the sign-in that was sent (to resend when Roblox renews it)
    pub sent: String,
    /// the Roblox account the sign-in belongs to
    pub user_id: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct Store {
    /// webhook url, DPAPI-encrypted (base64)
    webhook: String,
    events: Events,
    people: Vec<Person>,
    games: Vec<WatchedGame>,
    cloud: Option<Cloud>,
}

/// What the settings page sees: no secrets.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub has_webhook: bool,
    /// webhook with the secret part hidden
    pub webhook_hint: String,
    pub events: Events,
    pub people: Vec<Person>,
    pub games: Vec<WatchedGame>,
    pub cloud: bool,
    pub cloud_signin: bool,
}

fn path() -> std::path::PathBuf {
    data_dir().join("discord-hooks.json")
}

fn load() -> Store {
    read_json(&path()).unwrap_or_else(|| Store { events: Events { game: true, session: true, update: true, players: true, online: false }, ..Default::default() })
}

fn save(s: &Store) -> Res<()> {
    write_json(&path(), s)
}

fn seal(plain: &str) -> Res<String> {
    let enc = crate::auth::dpapi::protect(plain.as_bytes()).ok_or("Не удалось зашифровать")?;
    Ok(B64.encode(enc))
}

fn open(sealed: &str) -> Option<String> {
    let raw = B64.decode(sealed).ok()?;
    String::from_utf8(crate::auth::dpapi::unprotect(&raw)?).ok()
}

fn view(s: &Store) -> View {
    let hook = open(&s.webhook).unwrap_or_default();
    // https://discord.com/api/webhooks/123456/abcdef… → …/webhooks/123456/••••
    let hint = hook.rsplit_once('/').map(|(a, _)| format!("{a}/••••••")).unwrap_or_default();
    View {
        has_webhook: !hook.is_empty(),
        webhook_hint: hint,
        events: s.events.clone(),
        people: s.people.clone(),
        games: s.games.clone(),
        cloud: s.cloud.is_some(),
        cloud_signin: s.cloud.as_ref().map(|c| c.with_signin).unwrap_or(false),
    }
}

#[tauri::command]
pub fn hooks_get() -> View {
    view(&load())
}

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

fn ru() -> bool {
    use tauri::Manager;
    APP.get().map(|a| a.state::<crate::settings::SettingsStore>().get().is_ru()).unwrap_or(true)
}

// ---------- Discord ----------

async fn send(webhook: &str, embeds: Vec<Value>) -> Res<()> {
    if webhook.is_empty() || embeds.is_empty() {
        return Ok(());
    }
    for chunk in embeds.chunks(10) {
        let r = crate::deploy::http()
            .post(webhook)
            .timeout(Duration::from_secs(10))
            .json(&json!({ "username": "AniBlox", "embeds": chunk }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !r.status().is_success() {
            return Err(match r.status().as_u16() {
                401 | 404 => "Discord не принял вебхук — возможно, его удалили в канале".into(),
                429 => "Discord просит подождать: слишком много сообщений".into(),
                s => format!("Discord ответил ошибкой {s}"),
            });
        }
    }
    Ok(())
}

fn valid_hook(url: &str) -> bool {
    let u = url.trim();
    (u.starts_with("https://discord.com/api/webhooks/") || u.starts_with("https://discordapp.com/api/webhooks/") || u.starts_with("https://ptb.discord.com/api/webhooks/") || u.starts_with("https://canary.discord.com/api/webhooks/"))
        && u.len() > 50
}

#[tauri::command]
pub async fn hooks_set_webhook(url: String) -> Res<View> {
    let url = url.trim().to_string();
    let mut s = load();
    if url.is_empty() {
        s.webhook.clear();
    } else {
        if !valid_hook(&url) {
            return Err("Это не ссылка вебхука Discord. Она начинается с https://discord.com/api/webhooks/".into());
        }
        s.webhook = seal(&url)?;
    }
    save(&s)?;
    if s.cloud.is_some() {
        // the cloud keeps its own copy of the webhook
        deploy(&mut s, None).await?;
    }
    Ok(view(&s))
}

/// Sends a test card.
#[tauri::command]
pub async fn hooks_test() -> Res<()> {
    let hook = open(&load().webhook).ok_or("Сначала вставь ссылку вебхука")?;
    let (t, d) = if ru() {
        ("AniBlox на связи", "Уведомления будут приходить сюда.")
    } else {
        ("AniBlox is connected", "Notifications will come here.")
    };
    send(&hook, vec![json!({ "title": t, "description": d, "color": 0x22c55e, "timestamp": now_iso() })]).await
}

fn now_iso() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let days = secs / 86400;
    let rem = secs % 86400;
    // civil date from days since 1970-01-01
    let z = days as i64 + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[tauri::command]
pub async fn hooks_set(events: Events, people: Vec<Person>, games: Vec<WatchedGame>) -> Res<View> {
    let mut s = load();
    s.events = events;
    s.people = people;
    s.games = games;
    save(&s)?;
    if s.cloud.is_some() {
        push_config(&s).await?;
    }
    Ok(view(&s))
}

// ---------- from AniBlox itself ----------

/// AniBlox itself should watch friends for Discord (the cloud doesn't do it).
pub fn wants_friends() -> bool {
    let s = load();
    s.events.game && !s.webhook.is_empty() && !s.cloud.as_ref().map(|c| c.with_signin).unwrap_or(false)
}

/// A friend started playing (from the friend check). Only when the cloud doesn't do it already.
pub fn friend_playing(f: &crate::servers::FriendInGame) {
    let s = load();
    if !s.events.game || s.cloud.as_ref().map(|c| c.with_signin).unwrap_or(false) {
        return;
    }
    let Some(hook) = open(&s.webhook) else { return };
    let ru = ru();
    let name = if f.display_name.is_empty() { f.name.clone() } else { f.display_name.clone() };
    let place = if f.place_id > 0 { f.place_id } else { f.root_place_id };
    let mut e = json!({
        "author": { "name": format!("{} · @{}", if ru { "Друг" } else { "Friend" }, f.name), "url": format!("https://www.roblox.com/users/{}/profile", f.id) },
        "title": if f.game.is_empty() { if ru { format!("{name} зашёл в игру") } else { format!("{name} started playing") } } else if ru { format!("{name} играет в {}", f.game) } else { format!("{name} is playing {}", f.game) },
        "color": 0x22c55e,
        "timestamp": now_iso(),
    });
    if place > 0 {
        e["url"] = json!(format!("https://www.roblox.com/games/{place}"));
        if !f.job_id.is_empty() {
            e["description"] = json!(format!("[{}](https://www.roblox.com/games/start?placeId={place}&gameInstanceId={})", if ru { "Зайти к нему на сервер" } else { "Join their server" }, f.job_id));
        }
    }
    if !f.avatar.is_empty() {
        e["thumbnail"] = json!({ "url": f.avatar });
    }
    tauri::async_runtime::spawn(async move {
        let _ = send(&hook, vec![e]).await;
    });
}

/// The player's own session ended.
pub fn session_ended(name: &str, place_id: u64, icon: &str, minutes: u64, location: &str) {
    let s = load();
    if !s.events.session {
        return;
    }
    let Some(hook) = open(&s.webhook) else { return };
    let ru = ru();
    let time = if minutes >= 60 { format!("{} ч {} мин", minutes / 60, minutes % 60) } else { format!("{minutes} мин") };
    let time = if ru { time } else { time.replace(" ч ", " h ").replace(" мин", " min") };
    let mut e = json!({
        "title": if ru { format!("Сыграно: {name}") } else { format!("Played: {name}") },
        "description": if location.is_empty() { time.clone() } else { format!("{time} · {location}") },
        "url": format!("https://www.roblox.com/games/{place_id}"),
        "color": 0x6366f1,
        "timestamp": now_iso(),
    });
    if !icon.is_empty() {
        e["thumbnail"] = json!({ "url": icon });
    }
    tauri::async_runtime::spawn(async move {
        let _ = send(&hook, vec![e]).await;
    });
}

// ---------- the cloud (the player's own Cloudflare account) ----------

async fn cf(token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Res<Value> {
    let mut req = crate::deploy::http().request(method, format!("{CF}{path}")).bearer_auth(token).timeout(Duration::from_secs(30));
    if let Some(b) = body {
        req = req.json(&b);
    }
    let r = req.send().await.map_err(|e| e.to_string())?;
    let status = r.status();
    let v: Value = r.json().await.unwrap_or_default();
    if !status.is_success() || v["success"].as_bool() == Some(false) {
        let msg = v["errors"][0]["message"].as_str().unwrap_or("").to_string();
        return Err(match status.as_u16() {
            401 | 403 => "Cloudflare не принял токен. Проверь, что у него есть права Workers Scripts: Edit и Workers KV Storage: Edit".into(),
            _ => format!("Cloudflare: {}", if msg.is_empty() { status.to_string() } else { msg }),
        });
    }
    Ok(v)
}

async fn kv_put(token: &str, c: &Cloud, key: &str, value: String) -> Res<()> {
    let url = format!("{CF}/accounts/{}/storage/kv/namespaces/{}/values/{key}", c.account_id, c.namespace_id);
    let r = crate::deploy::http().put(url).bearer_auth(token).body(value).timeout(Duration::from_secs(30)).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("Cloudflare не сохранил данные ({})", r.status()));
    }
    Ok(())
}

fn fingerprint(cookie: &str) -> String {
    use md5::{Digest, Md5};
    hex::encode(Md5::digest(format!("aniblox:{cookie}").as_bytes()))
}

/// What the cloud should watch.
async fn push_config(s: &Store) -> Res<()> {
    let c = s.cloud.as_ref().ok_or("Облако не подключено")?;
    let token = open(&c.token).ok_or("Токен Cloudflare не читается — подключи облако заново")?;
    let cfg = json!({
        "lang": if ru() { "ru" } else { "en" },
        "me": c.user_id,
        "friends": c.with_signin,
        "ev": s.events,
        "people": s.people,
        "games": s.games,
    });
    kv_put(&token, c, "config", cfg.to_string()).await
}

/// Uploads the script with fresh secrets; with `signin` also the encrypted sign-in.
async fn deploy(s: &mut Store, signin: Option<(&str, u64)>) -> Res<()> {
    let c = s.cloud.clone().ok_or("Облако не подключено")?;
    let token = open(&c.token).ok_or("Токен Cloudflare не читается — подключи облако заново")?;
    let hook = open(&s.webhook).ok_or("Сначала вставь ссылку вебхука")?;

    // a new key every time: an old copy of the encrypted sign-in can't be opened with it
    let key = Aes256Gcm::generate_key(OsRng);
    if let Some((cookie, user)) = signin {
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let sealed = cipher.encrypt(&nonce, cookie.as_bytes()).map_err(|_| "Не удалось зашифровать вход")?;
        let mut blob = nonce.to_vec();
        blob.extend_from_slice(&sealed);
        kv_put(&token, &c, "cookie", B64.encode(blob)).await?;
        // forget what the cloud saw last (so it doesn't think the old sign-in is still dead)
        let _ = cf(&token, reqwest::Method::DELETE, &format!("/accounts/{}/storage/kv/namespaces/{}/values/state", c.account_id, c.namespace_id), None).await;
        if let Some(cl) = s.cloud.as_mut() {
            cl.sent = fingerprint(cookie);
            cl.user_id = user;
        }
    }

    let meta = json!({
        "main_module": "worker.js",
        "compatibility_date": "2024-09-23",
        "bindings": [
            { "type": "kv_namespace", "name": "KV", "namespace_id": c.namespace_id },
            { "type": "secret_text", "name": "KEY", "text": B64.encode(key) },
            { "type": "secret_text", "name": "WEBHOOK", "text": hook },
        ],
    });
    let form = reqwest::multipart::Form::new()
        .part("metadata", reqwest::multipart::Part::text(meta.to_string()).mime_str("application/json").map_err(|e| e.to_string())?)
        .part("worker.js", reqwest::multipart::Part::text(WORKER_JS).file_name("worker.js").mime_str("application/javascript+module").map_err(|e| e.to_string())?);
    let r = crate::deploy::http()
        .put(format!("{CF}/accounts/{}/workers/scripts/{SCRIPT}", c.account_id))
        .bearer_auth(&token)
        .multipart(form)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        let v: Value = r.json().await.unwrap_or_default();
        return Err(format!("Cloudflare не принял скрипт: {}", v["errors"][0]["message"].as_str().unwrap_or("ошибка")));
    }
    // once a minute
    cf(&token, reqwest::Method::PUT, &format!("/accounts/{}/workers/scripts/{SCRIPT}/schedules", c.account_id), Some(json!([{ "cron": "* * * * *" }]))).await?;
    save(s)?;
    push_config(s).await
}

/// Connects the player's own Cloudflare account. `signin`: also give the cloud the Roblox sign-in.
#[tauri::command]
pub async fn cloud_connect(token: String, signin: bool) -> Res<View> {
    let token = token.trim().to_string();
    if token.len() < 20 {
        return Err("Вставь токен Cloudflare целиком".into());
    }
    let mut s = load();
    if open(&s.webhook).is_none() {
        return Err("Сначала вставь ссылку вебхука Discord".into());
    }
    let accounts = cf(&token, reqwest::Method::GET, "/accounts?per_page=5", None).await?;
    let account_id = accounts["result"][0]["id"].as_str().ok_or("У токена нет доступа ни к одному аккаунту Cloudflare")?.to_string();
    // storage: reuse ours if it's already there
    let list = cf(&token, reqwest::Method::GET, &format!("/accounts/{account_id}/storage/kv/namespaces?per_page=100"), None).await?;
    let existing = list["result"].as_array().and_then(|a| a.iter().find(|n| n["title"].as_str() == Some("aniblox-cloud")).and_then(|n| n["id"].as_str().map(String::from)));
    let namespace_id = match existing {
        Some(id) => id,
        None => cf(&token, reqwest::Method::POST, &format!("/accounts/{account_id}/storage/kv/namespaces"), Some(json!({ "title": "aniblox-cloud" }))).await?["result"]["id"]
            .as_str()
            .ok_or("Cloudflare не создал хранилище")?
            .to_string(),
    };
    s.cloud = Some(Cloud { account_id, namespace_id, token: seal(&token)?, with_signin: signin, sent: String::new(), user_id: 0 });
    let session = if signin { crate::auth::cookie().zip(crate::auth::accounts().active.map(|a| a.id)) } else { None };
    if signin && session.is_none() {
        return Err("Чтобы облако видело друзей, войди в аккаунт Roblox в AniBlox".into());
    }
    let res = deploy(&mut s, session.as_ref().map(|(c, u)| (c.as_str(), *u))).await;
    if let Err(e) = res {
        // nothing half-done stays behind
        let _ = remove(&token, s.cloud.as_ref().unwrap()).await;
        s.cloud = None;
        save(&s)?;
        return Err(e);
    }
    Ok(view(&s))
}

/// Turns the cloud's Roblox sign-in on or off after connecting.
#[tauri::command]
pub async fn cloud_set_signin(on: bool) -> Res<View> {
    let mut s = load();
    let c = s.cloud.clone().ok_or("Облако не подключено")?;
    let token = open(&c.token).ok_or("Токен Cloudflare не читается — подключи облако заново")?;
    if on {
        let (cookie, user) = crate::auth::cookie()
            .zip(crate::auth::accounts().active.map(|a| a.id))
            .ok_or("Чтобы облако видело друзей, войди в аккаунт Roblox в AniBlox")?;
        if let Some(cl) = s.cloud.as_mut() {
            cl.with_signin = true;
        }
        if let Err(e) = deploy(&mut s, Some((&cookie, user))).await {
            if let Some(cl) = s.cloud.as_mut() {
                cl.with_signin = false;
            }
            save(&s)?;
            return Err(e);
        }
    } else {
        // the encrypted sign-in goes away, and the new key makes any old copy useless
        let _ = cf(&token, reqwest::Method::DELETE, &format!("/accounts/{}/storage/kv/namespaces/{}/values/cookie", c.account_id, c.namespace_id), None).await?;
        let _ = cf(&token, reqwest::Method::DELETE, &format!("/accounts/{}/storage/kv/namespaces/{}/values/state", c.account_id, c.namespace_id), None).await;
        if let Some(cl) = s.cloud.as_mut() {
            cl.with_signin = false;
            cl.sent = String::new();
            cl.user_id = 0;
        }
        deploy(&mut s, None).await?;
    }
    Ok(view(&s))
}

async fn remove(token: &str, c: &Cloud) -> Res<()> {
    let _ = cf(token, reqwest::Method::DELETE, &format!("/accounts/{}/workers/scripts/{SCRIPT}?force=true", c.account_id), None).await;
    cf(token, reqwest::Method::DELETE, &format!("/accounts/{}/storage/kv/namespaces/{}", c.account_id, c.namespace_id), None).await.map(|_| ())
}

/// Removes the script and everything it stored (the encrypted sign-in too) from Cloudflare.
#[tauri::command]
pub async fn cloud_disconnect() -> Res<View> {
    let mut s = load();
    if let Some(c) = s.cloud.clone() {
        if let Some(token) = open(&c.token) {
            remove(&token, &c).await?;
        }
    }
    s.cloud = None;
    save(&s)?;
    Ok(view(&s))
}

/// While AniBlox runs: if Roblox renewed the sign-in (or another account is active now),
/// the cloud gets the new one, encrypted with a new key.
pub fn start(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            let mut s = load();
            if let Some(c) = s.cloud.clone().filter(|c| c.with_signin) {
                if let (Some(cookie), Some(user)) = (crate::auth::cookie(), crate::auth::accounts().active.map(|a| a.id)) {
                    if fingerprint(&cookie) != c.sent || user != c.user_id {
                        if let Err(e) = deploy(&mut s, Some((&cookie, user))).await {
                            crate::util::log(format!("cloud resync: {e}"));
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(600)).await;
        }
    });
}
