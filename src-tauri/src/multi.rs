//! Several Roblox windows at once (off by default, the user is warned about the risk).
//! Roblox refuses a second copy when its named singleton objects already exist and belong to a
//! running player. AniBlox creates those names first and keeps them while it runs, the same way
//! MultiBloxy does. Nothing inside Roblox is touched: no injection, no memory access.

use crate::util::Res;

const NAMES: [&str; 2] = ["ROBLOX_singletonMutex", "ROBLOX_singletonEvent"];

#[cfg(windows)]
mod imp {
    use super::NAMES;
    use crate::util::Res;
    use std::sync::Mutex;
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows::Win32::System::Threading::CreateMutexW;

    static HELD: Mutex<Vec<isize>> = Mutex::new(Vec::new());

    pub fn is_held() -> bool {
        HELD.lock().map(|h| !h.is_empty()).unwrap_or(false)
    }

    pub fn hold() -> Res<()> {
        let mut held = HELD.lock().map_err(|_| "Мьютекс занят".to_string())?;
        if !held.is_empty() {
            return Ok(());
        }
        let mut got = Vec::new();
        for name in NAMES {
            let handle = unsafe { CreateMutexW(None, true, &HSTRING::from(name)) };
            let ok = match handle {
                Ok(h) => {
                    let existed = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
                    if existed {
                        unsafe {
                            let _ = CloseHandle(h);
                        }
                        false
                    } else {
                        got.push(h.0 as isize);
                        true
                    }
                }
                Err(_) => false,
            };
            if !ok {
                for h in got {
                    unsafe {
                        let _ = CloseHandle(HANDLE(h as *mut _));
                    }
                }
                return Err("Roblox уже запущен. Закройте все окна Roblox — после этого несколько окон заработают.".into());
            }
        }
        *held = got;
        Ok(())
    }

    pub fn release() {
        if let Ok(mut held) = HELD.lock() {
            for h in held.drain(..) {
                unsafe {
                    let _ = CloseHandle(HANDLE(h as *mut _));
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use crate::util::Res;
    pub fn is_held() -> bool {
        false
    }
    pub fn hold() -> Res<()> {
        let _ = super::NAMES;
        Ok(())
    }
    pub fn release() {}
}

pub use imp::{hold, is_held, release};

#[tauri::command]
pub fn set_multi_instance(store: tauri::State<'_, crate::settings::SettingsStore>, on: bool) -> Res<bool> {
    if on {
        hold()?;
    } else {
        release();
    }
    store.patch(serde_json::json!({ "multiInstance": on }))?;
    Ok(is_held())
}
