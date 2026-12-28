//! Global hotkeys (they work while Roblox has the focus). Windows RegisterHotKey: the keys belong
//! to AniBlox only while it runs, so nothing is changed in Roblox or the system.

use crate::settings::SettingsStore;
use crate::util::Res;
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// Every action with its default keys; the order is the order in settings.
pub const ACTIONS: [(&str, &str); 10] = [
    ("rejoin", "Ctrl+Alt+R"),
    ("hop", "Ctrl+Alt+N"),
    ("friend", "Ctrl+Alt+J"),
    ("copy", "Ctrl+Alt+C"),
    ("mute", "Ctrl+Alt+M"),
    ("window", "Ctrl+Alt+A"),
    ("kill", "Ctrl+Alt+Q"),
    ("studio", "Ctrl+Alt+S"),
    ("overlay", "Alt+O"),
    // held down while speaking
    ("voice", "Alt+V"),
];

pub fn defaults() -> BTreeMap<String, String> {
    ACTIONS.iter().map(|(a, k)| (a.to_string(), k.to_string())).collect()
}

/// "Ctrl+Alt+R" → (modifier bits, virtual key). Modifiers: Ctrl, Alt, Shift, Win.
pub fn parse(combo: &str) -> Option<(u32, u32)> {
    let mut mods = 0u32;
    let mut key = None;
    for part in combo.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => mods |= 0x2,
            "alt" => mods |= 0x1,
            "shift" => mods |= 0x4,
            "win" => mods |= 0x8,
            k => {
                let up = k.to_ascii_uppercase();
                let vk = if up.len() == 1 && up.chars().all(|c| c.is_ascii_alphanumeric()) {
                    up.chars().next()? as u32
                } else if let Some(n) = up.strip_prefix('F').and_then(|n| n.parse::<u32>().ok()).filter(|n| (1..=12).contains(n)) {
                    0x6F + n
                } else {
                    return None;
                };
                if key.replace(vk).is_some() {
                    return None;
                }
            }
        }
    }
    // a bare letter would steal it from every game: at least one modifier
    (mods != 0).then_some(())?;
    Some((mods, key?))
}

/// The thread that owns the registered keys (to stop it when the keys change).
static THREAD: Mutex<Option<u32>> = Mutex::new(None);

/// (Re)registers the keys from settings. Keys taken by another program are skipped.
pub fn reload(app: &AppHandle) {
    #[cfg(windows)]
    win::reload(app);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
mod win {
    use super::*;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT};
    use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, PostThreadMessageW, MSG, WM_HOTKEY, WM_QUIT};

    pub fn reload(app: &AppHandle) {
        if let Some(old) = THREAD.lock().ok().and_then(|mut t| t.take()) {
            unsafe {
                let _ = PostThreadMessageW(old, WM_QUIT, Default::default(), Default::default());
            }
        }
        let keys = app.state::<SettingsStore>().get().hotkeys;
        let list: Vec<(String, (u32, u32))> = ACTIONS
            .iter()
            // an action added in a newer AniBlox gets its default keys until the player changes them
            .filter_map(|(a, d)| keys.get(*a).map(String::as_str).or(Some(*d)).and_then(parse).map(|p| (a.to_string(), p)))
            .collect();
        if list.is_empty() {
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || unsafe {
            if let Ok(mut t) = THREAD.lock() {
                *t = Some(GetCurrentThreadId());
            }
            for (i, (_, (mods, vk))) in list.iter().enumerate() {
                // fails when another program already uses the keys: that one keeps them
                let _ = RegisterHotKey(None, i as i32 + 1, HOT_KEY_MODIFIERS(*mods) | MOD_NOREPEAT, *vk);
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                if msg.message == WM_HOTKEY {
                    if let Some((action, (_, vk))) = list.get(msg.wParam.0.wrapping_sub(1)) {
                        let (app, action, vk) = (app.clone(), action.clone(), *vk);
                        if action == "voice" {
                            std::thread::spawn(move || crate::voice::on_hotkey(&app, vk));
                            continue;
                        }
                        std::thread::spawn(move || run(&app, &action));
                    }
                }
            }
            for i in 0..list.len() {
                let _ = UnregisterHotKey(None, i as i32 + 1);
            }
        });
    }
}

fn ru(app: &AppHandle) -> bool {
    app.state::<SettingsStore>().get().is_ru()
}

/// Runs an action (never on the main thread: some open windows).
fn run(app: &AppHandle, action: &str) {
    let tr = |r: &str, e: &str| if ru(app) { r.to_string() } else { e.to_string() };
    match action {
        "rejoin" | "hop" | "kill" => crate::tray::action(app, action),
        "overlay" => crate::overlay::toggle_edit(app),
        "studio" => match crate::studio::open_last() {
            Ok(name) => crate::notify::info(app, tr(&format!("Открываю в Studio: {name}"), &format!("Opening in Studio: {name}"))),
            Err(e) => crate::notify::info(app, tr(&e, "Nothing was opened in Studio yet")),
        },
        "window" => match app.get_webview_window("main") {
            Some(w) if w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false) => {
                let _ = w.destroy();
            }
            _ => crate::ui::open_main(app),
        },
        "friend" => match app.state::<crate::notify::NotifyHub>().last_friend() {
            Some(f) => {
                let _ = tauri::async_runtime::block_on(crate::notify::notify_join(app.clone(), f.place_id, f.job_id.clone()));
                crate::notify::info(app, tr(&format!("Захожу к {}", name(&f)), &format!("Joining {}", name(&f))));
            }
            None => crate::notify::info(app, tr("Пока не было уведомлений о друзьях", "No friend pop-ups yet")),
        },
        "copy" => {
            let s = app.state::<crate::activity::ActivityHub>().session();
            let text = if s.place_id == 0 || s.status == "idle" {
                tr("Сейчас не в игре", "Not in a game")
            } else if s.private_server || s.job_id.is_empty() {
                tr("Это приватный сервер — по ссылке на него не зайти", "It's a private server — it can't be joined by link")
            } else {
                // an invite page on the AniBlox site: opens Roblox on this server, AniBlox not needed
                let link = format!("https://aniblox.pages.dev/join/{}/{}", s.place_id, s.job_id);
                if crate::shell::copy_text(&link).is_ok() {
                    tr("Приглашение на сервер скопировано", "Server invite copied")
                } else {
                    tr("Не удалось скопировать ссылку", "Couldn't copy the link")
                }
            };
            crate::notify::info(app, text);
        }
        "mute" => {
            let text = match crate::shell::toggle_roblox_mute() {
                Ok(Some(true)) => tr("Звук Roblox выключен", "Roblox muted"),
                Ok(Some(false)) => tr("Звук Roblox включён", "Roblox unmuted"),
                _ => tr("Roblox сейчас не играет звук", "Roblox isn't playing sound"),
            };
            crate::notify::info(app, text);
        }
        _ => {}
    }
}

fn name(f: &crate::servers::FriendInGame) -> String {
    if f.display_name.is_empty() { f.name.clone() } else { f.display_name.clone() }
}

/// Saves new keys from settings and registers them.
#[tauri::command]
pub fn set_hotkeys(app: AppHandle, keys: BTreeMap<String, String>) -> Res<()> {
    for (action, combo) in &keys {
        if !ACTIONS.iter().any(|(a, _)| a == action) {
            return Err(format!("Неизвестное действие: {action}"));
        }
        if !combo.is_empty() && parse(combo).is_none() {
            return Err(format!("Не подходит сочетание: {combo}"));
        }
    }
    app.state::<SettingsStore>().patch(serde_json::json!({ "hotkeys": keys }))?;
    reload(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn combos() {
        assert_eq!(parse("Ctrl+Alt+R"), Some((0x3, 'R' as u32)));
        assert_eq!(parse("Shift+F5"), Some((0x4, 0x74)));
        assert_eq!(parse("Ctrl+1"), Some((0x2, '1' as u32)));
        assert_eq!(parse("R"), None);
        assert_eq!(parse("Ctrl+Alt"), None);
        assert_eq!(parse("Ctrl+R+T"), None);
        assert_eq!(parse("Ctrl+F13"), None);
    }
}
