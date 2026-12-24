//! AniBlox's account on its site (aniblox.pages.dev): a Roblox account is proved once and the
//! site gives a key, kept here per account. The key lets the launcher keep shared look renders
//! and publish the profile page. The Roblox session itself never leaves this computer.

use crate::util::{data_dir, Ctx, Res};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

const SITE: &str = "https://aniblox.pages.dev";

fn keys_path() -> std::path::PathBuf {
    data_dir().join("site-keys.json")
}

fn keys() -> HashMap<String, String> {
    crate::util::read_json(&keys_path()).unwrap_or_default()
}

fn key_of(uid: u64) -> Option<String> {
    keys().remove(&uid.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteStatus {
    /// signed in to Roblox in AniBlox
    pub signed_in: bool,
    /// this account is proved on the site
    pub verified: bool,
}

#[tauri::command]
pub fn site_status() -> SiteStatus {
    let acc = crate::auth::account();
    SiteStatus { signed_in: acc.is_some(), verified: acc.map(|a| key_of(a.id).is_some()).unwrap_or(false) }
}

async fn site_post(path: &str, body: &Value, key: Option<&str>) -> Res<Value> {
    let mut req = crate::deploy::http().post(format!("{SITE}{path}")).timeout(Duration::from_secs(20)).json(body);
    if let Some(k) = key {
        req = req.header("Authorization", format!("Bearer {k}"));
    }
    let r = req.send().await.ctx("Сайт AniBlox недоступен")?;
    let status = r.status();
    let v: Value = r.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(v["error"].as_str().map(String::from).unwrap_or_else(|| format!("Сайт AniBlox ответил {status}")));
    }
    Ok(v)
}

async fn set_description(text: &str) -> Res<String> {
    let v = crate::auth::post_json("https://users.roblox.com/v1/description", &json!({ "description": text }), &[]).await?;
    Ok(v["description"].as_str().unwrap_or("").to_string())
}

/// Proves the active account: the site's code goes into the profile's description for a few
/// seconds, the site sees it on the public profile, the old description comes back.
#[tauri::command]
pub async fn site_verify() -> Res<SiteStatus> {
    let acc = crate::auth::account().ok_or("Нужно войти в аккаунт Roblox")?;
    let code = site_post("/api/auth/start", &json!({ "userId": acc.id }), None).await?["code"].as_str().unwrap_or("").to_string();
    if code.is_empty() {
        return Err("Сайт AniBlox не выдал код".into());
    }
    let old = crate::auth::get_json("https://users.roblox.com/v1/description").await?["description"].as_str().unwrap_or("").to_string();
    // Roblox keeps up to 1000 characters; a long description gives way to the code for a moment
    let with_code = if old.chars().count() + code.len() + 1 <= 1000 { if old.is_empty() { code.clone() } else { format!("{old}\n{code}") } } else { code.clone() };
    let result = async {
        let shown = set_description(&with_code).await?;
        if !shown.to_lowercase().contains(&code) {
            return Err("Фильтр Roblox скрыл код в описании. Повторите попытку: слова кода будут другими".to_string());
        }
        // Roblox's public profile can lag behind the change by a minute or more: up to 2 minutes
        let mut last = String::new();
        for i in 0..24 {
            tokio::time::sleep(Duration::from_millis(if i == 0 { 2000 } else { 5000 })).await;
            match site_post("/api/auth/finish", &json!({ "userId": acc.id }), None).await {
                Ok(v) => return v["token"].as_str().map(String::from).ok_or_else(|| "Сайт AniBlox не выдал ключ".to_string()),
                // only "not visible yet" is worth waiting for
                Err(e) if e.contains("ещё не виден") => last = e,
                Err(e) => return Err(e),
            }
        }
        Err(format!("{last}. Roblox не показал новое описание за 2 минуты, попробуйте ещё раз позже"))
    }
    .await;
    // the description goes back whatever happened
    if let Err(e) = set_description(&old).await {
        crate::util::log(format!("site: description not restored: {e}"));
    }
    let token = result?;
    let mut all = keys();
    all.insert(acc.id.to_string(), token);
    crate::util::write_json(&keys_path(), &all)?;
    Ok(site_status())
}

/// Forgets this computer's key for the active account (the site keeps nothing else to undo).
#[tauri::command]
pub fn site_forget() -> SiteStatus {
    if let Some(acc) = crate::auth::account() {
        let mut all = keys();
        all.remove(&acc.id.to_string());
        let _ = crate::util::write_json(&keys_path(), &all);
    }
    site_status()
}

/// Keeps a Roblox render on the site for a shared look; returns its key for the link.
#[tauri::command]
pub async fn site_keep_render(img: String) -> Res<String> {
    let acc = crate::auth::account().ok_or("Нужно войти в аккаунт Roblox")?;
    let key = key_of(acc.id).ok_or("Аккаунт не подтверждён на сайте")?;
    let v = site_post("/api/look", &json!({ "img": img }), Some(&key)).await?;
    v["key"].as_str().map(String::from).ok_or_else(|| "Сайт AniBlox не сохранил картинку".into())
}

// ---------- the public profile page ----------

/// What goes to the profile page: only the parts the player chose to show.
fn profile_data(s: &crate::settings::Settings) -> Value {
    let p = &s.profile;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let mut h = crate::activity::history();
    h.retain(|e| e.end > e.start);
    h.sort_by_key(|e| std::cmp::Reverse(e.end));
    let mut out = json!({ "bg": p.bg });
    if p.hours {
        let all: u64 = h.iter().map(|e| e.end - e.start).sum();
        let week_from = now.saturating_sub(7 * 86400);
        let week: u64 = h.iter().filter(|e| e.end > week_from).map(|e| e.end - e.start.max(week_from)).sum();
        let since = h.iter().map(|e| e.start).min().unwrap_or(0);
        out["hours"] = json!({ "all": all, "week": week, "since": since });
    }
    if p.top {
        // by game: the universe when known, else the place
        let mut by: Vec<(u64, u64, String, u64)> = Vec::new();
        for e in &h {
            let id = if e.universe_id > 0 { e.universe_id } else { e.place_id };
            let place = if e.root_place_id > 0 { e.root_place_id } else { e.place_id };
            match by.iter_mut().find(|x| x.0 == id) {
                Some(x) => x.3 += e.end - e.start,
                None => by.push((id, place, e.name.clone(), e.end - e.start)),
            }
        }
        by.sort_by_key(|x| std::cmp::Reverse(x.3));
        out["top"] = json!(by.iter().take(6).map(|x| json!({ "p": x.1, "n": x.2, "s": x.3 })).collect::<Vec<_>>());
    }
    if p.recent {
        out["recent"] = json!(h
            .iter()
            .take(8)
            .map(|e| json!({ "p": if e.root_place_id > 0 { e.root_place_id } else { e.place_id }, "n": e.name, "at": e.end, "s": e.end - e.start }))
            .collect::<Vec<_>>());
    }
    if p.favs {
        out["favs"] = json!(s.favorites.iter().take(12).map(|f| json!({ "p": f.place_id, "n": f.name })).collect::<Vec<_>>());
    }
    out
}

static PUSHED: std::sync::Mutex<u64> = std::sync::Mutex::new(0);

async fn push(s: &crate::settings::Settings) -> Res<()> {
    let acc = crate::auth::account().ok_or("Нужно войти в аккаунт Roblox")?;
    let key = key_of(acc.id).ok_or("Аккаунт не подтверждён на сайте")?;
    let body = if s.profile.public { json!({ "public": true, "data": profile_data(s) }) } else { json!({ "public": false }) };
    site_post("/api/profile", &body, Some(&key)).await?;
    *PUSHED.lock().unwrap_or_else(|e| e.into_inner()) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    Ok(())
}

/// Sends the profile now (after its settings changed), or closes it when it is off.
#[tauri::command]
pub async fn site_profile_push(store: tauri::State<'_, crate::settings::SettingsStore>) -> Res<()> {
    let s = store.get();
    push(&s).await
}

/// After Roblox closes: the page's playtime and games catch up, at most every 3 hours
/// (each update is a write, and the site's free storage allows 1000 a day for everyone).
pub fn profile_after_session(s: crate::settings::Settings) {
    if !s.profile.public || !site_status().verified {
        return;
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if now.saturating_sub(*PUSHED.lock().unwrap_or_else(|e| e.into_inner())) < 3 * 3600 {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = push(&s).await {
            crate::util::log(format!("site: profile not updated: {e}"));
        }
    });
}
