//! Optional Roblox accounts (one or several). Each account is signed in on roblox.com in a
//! private AniBlox window; its session cookie is stored encrypted with Windows DPAPI (only this
//! Windows user can read it) and sent to *.roblox.com only. The active account is used for:
//! server regions and ping, friends, the profile — and for starting games as that account
//! (an authentication ticket, the way the Roblox website starts the player itself).
//! Removing an account also ends its session on Roblox's side.

use crate::util::{data_dir, Ctx, Res};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: u64,
    pub name: String,
    pub display_name: String,
    pub avatar: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    account: Account,
    cookie: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
struct Vault {
    active: u64,
    list: Vec<Stored>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Accounts {
    pub active: Option<Account>,
    pub list: Vec<Account>,
}

static VAULT: Mutex<Option<Vault>> = Mutex::new(None);
static CSRF: Mutex<Option<HashMap<u64, String>>> = Mutex::new(None);

fn vault_path() -> std::path::PathBuf {
    data_dir().join("accounts.bin")
}

#[cfg(windows)]
pub(crate) mod dpapi {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};

    fn run(data: &[u8], protect: bool) -> Option<Vec<u8>> {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        unsafe {
            let ok = if protect {
                CryptProtectData(&input, None, None, None, None, 0, &mut out)
            } else {
                CryptUnprotectData(&input, None, None, None, None, 0, &mut out)
            };
            ok.ok()?;
            let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            let _ = LocalFree(Some(HLOCAL(out.pbData as *mut _)));
            Some(bytes)
        }
    }
    pub fn protect(d: &[u8]) -> Option<Vec<u8>> {
        run(d, true)
    }
    pub fn unprotect(d: &[u8]) -> Option<Vec<u8>> {
        run(d, false)
    }
}

#[cfg(not(windows))]
pub(crate) mod dpapi {
    // only for building and testing outside Windows: no real protection there
    pub fn protect(d: &[u8]) -> Option<Vec<u8>> {
        Some(d.to_vec())
    }
    pub fn unprotect(d: &[u8]) -> Option<Vec<u8>> {
        Some(d.to_vec())
    }
}

fn load() -> Vault {
    if let Some(v) = VAULT.lock().ok().and_then(|v| v.clone()) {
        return v;
    }
    let mut v: Vault = std::fs::read(vault_path())
        .ok()
        .and_then(|raw| dpapi::unprotect(&raw))
        .and_then(|plain| serde_json::from_slice(&plain).ok())
        .unwrap_or_default();
    // the first version kept a single account in account.bin + account.json
    let old_bin = data_dir().join("account.bin");
    if v.list.is_empty() && old_bin.exists() {
        let cookie = std::fs::read(&old_bin).ok().and_then(|r| dpapi::unprotect(&r)).and_then(|p| String::from_utf8(p).ok());
        let account: Account = crate::util::read_json(&data_dir().join("account.json")).unwrap_or_default();
        if let Some(cookie) = cookie {
            v = Vault { active: account.id, list: vec![Stored { account, cookie }] };
            let _ = save(&v);
        }
        let _ = std::fs::remove_file(old_bin);
        let _ = std::fs::remove_file(data_dir().join("account.json"));
    }
    if let Ok(mut g) = VAULT.lock() {
        *g = Some(v.clone());
    }
    v
}

fn save(v: &Vault) -> Res<()> {
    let plain = serde_json::to_vec(v).ctx("Аккаунты")?;
    let enc = dpapi::protect(&plain).ok_or("Не удалось зашифровать вход")?;
    std::fs::create_dir_all(data_dir()).ctx("Папка AniBlox")?;
    std::fs::write(vault_path(), enc).ctx("Сохранение входа")?;
    if let Ok(mut g) = VAULT.lock() {
        *g = Some(v.clone());
    }
    Ok(())
}

fn active() -> Option<Stored> {
    let v = load();
    v.list.iter().find(|s| s.account.id == v.active).or(v.list.first()).cloned()
}

/// The active account's session cookie, if signed in.
pub fn cookie() -> Option<String> {
    active().map(|s| s.cookie)
}

pub fn is_signed_in() -> bool {
    active().is_some()
}

fn summary(v: &Vault) -> Accounts {
    Accounts {
        active: v.list.iter().find(|s| s.account.id == v.active).or(v.list.first()).map(|s| s.account.clone()),
        list: v.list.iter().map(|s| s.account.clone()).collect(),
    }
}

/// GET to a roblox.com API with the active session (if any).
pub async fn get_json(url: &str) -> Res<serde_json::Value> {
    let mut req = crate::deploy::http().get(url).timeout(Duration::from_secs(12));
    if let Some(c) = cookie() {
        req = req.header("Cookie", format!(".ROBLOSECURITY={c}"));
    }
    let resp = req.send().await.ctx("Roblox API")?;
    if resp.status().as_u16() == 429 {
        return Err("Roblox просит подождать (слишком много запросов). Повторите через минуту.".into());
    }
    resp.error_for_status().ctx("Roblox API")?.json().await.ctx("Roblox API")
}

/// POST with a session and Roblox's CSRF token (fetched on the first 403). Returns the response.
async fn post_raw(cookie: &str, owner: u64, url: &str, body: &serde_json::Value, extra: &[(&str, &str)]) -> Res<reqwest::Response> {
    let client = crate::deploy::http();
    for _ in 0..2 {
        let token = CSRF.lock().ok().and_then(|m| m.as_ref().and_then(|m| m.get(&owner).cloned())).unwrap_or_default();
        let mut req = client
            .post(url)
            .timeout(Duration::from_secs(12))
            .header("Cookie", format!(".ROBLOSECURITY={cookie}"))
            .header("x-csrf-token", token)
            .header("Referer", "https://www.roblox.com/")
            .json(body);
        for (k, v) in extra {
            req = req.header(*k, *v);
        }
        let resp = req.send().await.ctx("Roblox API")?;
        if resp.status().as_u16() == 403 {
            if let Some(t) = resp.headers().get("x-csrf-token").and_then(|v| v.to_str().ok()) {
                if let Ok(mut m) = CSRF.lock() {
                    m.get_or_insert_with(HashMap::new).insert(owner, t.to_string());
                }
                continue;
            }
        }
        match resp.status().as_u16() {
            401 => return Err("Вход в Roblox устарел — войдите в этот аккаунт заново".into()),
            429 => return Err("Roblox просит подождать (слишком много запросов)".into()),
            _ => return Ok(resp),
        }
    }
    Err("Roblox не принял запрос".into())
}

/// POST JSON as the active account.
pub async fn post_json(url: &str, body: &serde_json::Value, extra: &[(&str, &str)]) -> Res<serde_json::Value> {
    let s = active().ok_or("Нужно войти в аккаунт Roblox")?;
    let resp = post_raw(&s.cookie, s.account.id, url, body, extra).await?;
    resp.error_for_status().ctx("Roblox API")?.json().await.ctx("Roblox API")
}

/// One-time ticket that lets the Roblox player sign in as the active account.
pub async fn auth_ticket() -> Res<String> {
    let s = active().ok_or("Нужно войти в аккаунт Roblox")?;
    let resp = post_raw(&s.cookie, s.account.id, "https://auth.roblox.com/v1/authentication-ticket", &serde_json::json!({}), &[]).await?;
    resp.headers()
        .get("rbx-authentication-ticket")
        .and_then(|v| v.to_str().ok())
        .map(String::from)
        .ok_or_else(|| "Roblox не выдал пропуск для запуска".to_string())
}

async fn fetch_account(cookie: &str) -> Res<Account> {
    let me: serde_json::Value = crate::deploy::http()
        .get("https://users.roblox.com/v1/users/authenticated")
        .header("Cookie", format!(".ROBLOSECURITY={cookie}"))
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .ctx("Roblox API")?
        .error_for_status()
        .ctx("Не удалось войти")?
        .json()
        .await
        .ctx("Roblox API")?;
    let id = me["id"].as_u64().ok_or("Не удалось войти")?;
    let thumb = get_json(&format!("https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds={id}&size=150x150&format=Png&isCircular=false"))
        .await
        .ok();
    Ok(Account {
        id,
        name: me["name"].as_str().unwrap_or("").into(),
        display_name: me["displayName"].as_str().unwrap_or("").into(),
        avatar: thumb.and_then(|t| t["data"][0]["imageUrl"].as_str().map(String::from)).unwrap_or_default(),
    })
}

/// Back-compat for the interface: the active account.
#[tauri::command]
pub fn account() -> Option<Account> {
    active().map(|s| s.account)
}

#[tauri::command]
pub fn accounts() -> Accounts {
    summary(&load())
}

/// Windows 11 paints the title bar and border of the sign-in window in the launcher's colours:
/// [panel, text, line] as [r, g, b]. Older Windows ignore it and keep the dark/light title bar.
fn paint_frame(w: &tauri::WebviewWindow, f: &[Vec<u8>]) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR};
        let colorref = |c: &Vec<u8>| -> u32 { c.first().copied().unwrap_or(0) as u32 | (c.get(1).copied().unwrap_or(0) as u32) << 8 | (c.get(2).copied().unwrap_or(0) as u32) << 16 };
        for (attr, c) in [(DWMWA_CAPTION_COLOR, f.first()), (DWMWA_TEXT_COLOR, f.get(1)), (DWMWA_BORDER_COLOR, f.get(2))] {
            let Some(c) = c.filter(|c| c.len() == 3) else { continue };
            let v = colorref(c);
            unsafe {
                let _ = DwmSetWindowAttribute(windows::Win32::Foundation::HWND(hwnd.0), attr, &v as *const u32 as *const core::ffi::c_void, 4);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (w, f);
}

/// Opens roblox.com/login in a private window; a new account is added (or an existing one renewed)
/// and becomes active. Async: on Windows a window built in a synchronous command deadlocks.
#[tauri::command]
pub async fn login(app: AppHandle, frame: Option<Vec<Vec<u8>>>) -> Res<()> {
    if let Some(w) = app.get_webview_window("login") {
        let _ = w.set_focus();
        return Ok(());
    }
    // a double click on "Sign in": one window
    let Some(_guard) = crate::ui::Building::claim("login") else { return Ok(()) };
    let url = "https://www.roblox.com/login".parse().ctx("Адрес")?;
    let win = WebviewWindowBuilder::new(&app, "login", WebviewUrl::External(url))
        .title("AniBlox — Roblox")
        .inner_size(480.0, 720.0)
        .center()
        // private mode: nothing of this window stays on disk, and every login starts clean
        .incognito(true)
        .theme(Some(match frame.as_ref().and_then(|f| f.first()) {
            Some(c) if c.len() == 3 && (c[0] as u32 * 299 + c[1] as u32 * 587 + c[2] as u32 * 114) / 1000 > 140 => tauri::Theme::Light,
            _ => tauri::Theme::Dark,
        }))
        .build()
        .ctx("Не удалось открыть окно входа")?;
    if let Some(f) = &frame {
        paint_frame(&win, f);
    }
    let app2 = app.clone();
    // cookies can't be read inside a command on Windows (deadlock), so a thread polls them
    std::thread::spawn(move || {
        let roblox: tauri::Url = "https://www.roblox.com".parse().expect("url");
        for _ in 0..900 {
            std::thread::sleep(Duration::from_millis(700));
            let Some(w) = app2.get_webview_window("login") else { return };
            let found = w
                .cookies_for_url(roblox.clone())
                .ok()
                .and_then(|cs| cs.into_iter().find(|c| c.name() == ".ROBLOSECURITY").map(|c| c.value().to_string()));
            let Some(cookie) = found.filter(|v| !v.is_empty()) else { continue };
            let _ = w.destroy();
            tauri::async_runtime::block_on(async {
                match fetch_account(&cookie).await {
                    Ok(acc) => {
                        let mut v = load();
                        v.list.retain(|s| s.account.id != acc.id);
                        v.list.push(Stored { account: acc.clone(), cookie });
                        v.active = acc.id;
                        match save(&v) {
                            Ok(()) => {
                                let _ = app2.emit("account", Some(acc));
                            }
                            Err(e) => {
                                let _ = app2.emit("account-error", e);
                            }
                        }
                    }
                    Err(e) => {
                        let _ = app2.emit("account-error", e);
                    }
                }
            });
            return;
        }
        let _ = win.destroy();
    });
    Ok(())
}

#[tauri::command]
pub fn switch_account(app: AppHandle, id: u64) -> Res<Accounts> {
    let mut v = load();
    if !v.list.iter().any(|s| s.account.id == id) {
        return Err("Такого аккаунта нет".into());
    }
    v.active = id;
    save(&v)?;
    let sum = summary(&v);
    let _ = app.emit("account", sum.active.clone());
    Ok(sum)
}

/// Removes an account from AniBlox and ends its session on Roblox.
#[tauri::command]
pub async fn remove_account(app: AppHandle, id: u64) -> Res<Accounts> {
    let mut v = load();
    if let Some(s) = v.list.iter().find(|s| s.account.id == id).cloned() {
        let _ = post_raw(&s.cookie, id, "https://auth.roblox.com/v2/logout", &serde_json::json!({}), &[]).await;
    }
    v.list.retain(|s| s.account.id != id);
    if v.active == id {
        v.active = v.list.first().map(|s| s.account.id).unwrap_or(0);
    }
    if v.list.is_empty() {
        let _ = std::fs::remove_file(vault_path());
        if let Ok(mut g) = VAULT.lock() {
            *g = Some(Vault::default());
        }
    } else {
        save(&v)?;
    }
    let sum = summary(&v);
    let _ = app.emit("account", sum.active.clone());
    Ok(sum)
}

/// Signs out of the active account.
#[tauri::command]
pub async fn logout(app: AppHandle) -> Res<()> {
    if let Some(s) = active() {
        remove_account(app, s.account.id).await?;
    }
    Ok(())
}

/// Refreshes names and avatars (and drops nothing: a stale session shows up on use).
#[tauri::command]
pub async fn refresh_account() -> Res<Option<Account>> {
    let mut v = load();
    for s in v.list.iter_mut() {
        if let Ok(acc) = fetch_account(&s.cookie).await {
            s.account = acc;
        }
    }
    save(&v)?;
    Ok(summary(&v).active)
}
