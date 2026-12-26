//! AniBlox's account on its site (aniblox.pages.dev): a Roblox account is proved once and the
//! site gives a key, kept here per account. The key lets the launcher keep shared look renders
//! and publish the profile page; "Unlink" deletes all of it from the site. The Roblox session
//! itself never leaves this computer.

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

/// Proves the active account: the site gives a colour, the avatar's torso takes it for a few
/// seconds, the site sees it on the public avatar, the old colours come back. (Roblox no longer
/// shows profile descriptions to outsiders; avatar colours are public, and only the owner can set them.)
#[tauri::command]
pub async fn site_verify() -> Res<SiteStatus> {
    let acc = crate::auth::account().ok_or("Нужно войти в аккаунт Roblox")?;
    let code = site_post("/api/auth/start", &json!({ "userId": acc.id }), None).await?["code"].as_str().unwrap_or("").to_string();
    if code.len() != 6 {
        return Err("Сайт AniBlox не выдал код".into());
    }
    let old = crate::auth::get_json("https://avatar.roblox.com/v2/avatar/avatar").await?["bodyColor3s"].clone();
    if !old.is_object() {
        return Err("Не удалось прочитать цвета аватара".into());
    }
    let mut with_code = old.clone();
    with_code["torsoColor3"] = json!(code);
    let result = async {
        crate::auth::post_json("https://avatar.roblox.com/v2/avatar/set-body-colors", &with_code, &[]).await?;
        let mut last = String::new();
        for i in 0..20 {
            tokio::time::sleep(Duration::from_millis(if i == 0 { 1500 } else { 3000 })).await;
            match site_post("/api/auth/finish", &json!({ "userId": acc.id }), None).await {
                Ok(v) => return v["token"].as_str().map(String::from).ok_or_else(|| "Сайт AniBlox не выдал ключ".to_string()),
                // only "not visible yet" is worth waiting for
                Err(e) if e.contains("ещё не виден") => last = e,
                Err(e) => return Err(e),
            }
        }
        Err(format!("{last}. Roblox не показал новый цвет за минуту, попробуйте ещё раз позже"))
    }
    .await;
    // the colours go back whatever happened
    if let Err(e) = crate::auth::post_json("https://avatar.roblox.com/v2/avatar/set-body-colors", &old, &[]).await {
        crate::util::log(format!("site: body colours not restored: {e}"));
    }
    let token = result?;
    let mut all = keys();
    all.insert(acc.id.to_string(), token);
    crate::util::write_json(&keys_path(), &all)?;
    Ok(site_status())
}

/// "Unlink": deletes everything the site keeps for the active account (its keys, the profile page,
/// the kept pictures of shared looks), then this computer's key. If the site can't be reached the
/// key stays, so unlinking can be tried again.
#[tauri::command]
pub async fn site_forget() -> Res<SiteStatus> {
    if let Some(acc) = crate::auth::account() {
        if let Some(key) = key_of(acc.id) {
            match site_post("/api/auth/forget", &json!({}), Some(&key)).await {
                Ok(_) => {}
                // the site no longer knows this key: there is nothing left there to delete
                Err(e) if e == "Аккаунт не подтверждён" => {}
                Err(e) => return Err(e),
            }
        }
        let mut all = keys();
        all.remove(&acc.id.to_string());
        crate::util::write_json(&keys_path(), &all)?;
    }
    Ok(site_status())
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

/// A game ended (or AniBlox started): the page should catch up. The update itself waits for
/// `watch`, at most one every 20 minutes, so several short games in a row make one write
/// (the site's free storage allows 1000 writes a day for everyone) and the last one is never lost.
static DIRTY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn profile_after_session(_s: crate::settings::Settings) {
    DIRTY.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Sends the waiting profile update once the 20 minutes since the last one have passed.
pub fn watch(app: &tauri::AppHandle) {
    use tauri::Manager;
    let app = app.clone();
    // the page catches up with what was played while AniBlox was closed
    DIRTY.store(true, std::sync::atomic::Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(90)).await;
        loop {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let last = *PUSHED.lock().unwrap_or_else(|e| e.into_inner());
            if DIRTY.load(std::sync::atomic::Ordering::SeqCst) && now.saturating_sub(last) >= 20 * 60 {
                let s = app.state::<crate::settings::SettingsStore>().get();
                if s.profile.public && site_status().verified {
                    // cleared before sending: a game that ends while it's being sent isn't lost
                    DIRTY.store(false, std::sync::atomic::Ordering::SeqCst);
                    if let Err(e) = push(&s).await {
                        // offline or the site is busy: tried again in a minute
                        DIRTY.store(true, std::sync::atomic::Ordering::SeqCst);
                        crate::util::log(format!("site: profile not updated: {e}"));
                    }
                } else {
                    DIRTY.store(false, std::sync::atomic::Ordering::SeqCst);
                }
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}
