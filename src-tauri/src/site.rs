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
        // the public profile can lag a few seconds behind
        let mut last = String::new();
        for i in 0..6 {
            tokio::time::sleep(Duration::from_millis(if i == 0 { 1500 } else { 2500 })).await;
            match site_post("/api/auth/finish", &json!({ "userId": acc.id }), None).await {
                Ok(v) => return v["token"].as_str().map(String::from).ok_or_else(|| "Сайт AniBlox не выдал ключ".to_string()),
                Err(e) => last = e,
            }
        }
        Err(last)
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
