//! Roblox links from websites (roblox:// and roblox-player:) go to whichever program is written in
//! HKCU\Software\Classes\<scheme>\shell\open\command. AniBlox puts itself there, the same way
//! Bloxstrap does, and can hand the links back to the stock Roblox when turned off.

use crate::util::Res;

pub const SCHEMES: [&str; 2] = ["roblox", "roblox-player"];

#[cfg(windows)]
mod imp {
    use super::SCHEMES;
    use crate::util::{Ctx, Res};
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    fn exe() -> Res<String> {
        let p = std::env::current_exe().ctx("Не найден путь к AniBlox")?;
        Ok(p.to_string_lossy().into_owned())
    }

    fn set_handler(scheme: &str, program: &str, args: &str) -> Res<()> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu.create_subkey(format!(r"Software\Classes\{scheme}")).ctx("Реестр")?;
        key.set_value("", &"URL: Roblox Protocol").ctx("Реестр")?;
        key.set_value("URL Protocol", &"").ctx("Реестр")?;
        let (icon, _) = key.create_subkey("DefaultIcon").ctx("Реестр")?;
        icon.set_value("", &format!("\"{program}\",0")).ctx("Реестр")?;
        let (cmd, _) = key.create_subkey(r"shell\open\command").ctx("Реестр")?;
        cmd.set_value("", &format!("\"{program}\" {args}")).ctx("Реестр")?;
        Ok(())
    }

    pub fn register() -> Res<()> {
        let me = exe()?;
        for s in SCHEMES {
            set_handler(s, &me, "\"%1\"")?;
        }
        Ok(())
    }

    pub fn is_registered() -> bool {
        let Ok(me) = exe() else { return false };
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        SCHEMES.iter().all(|s| {
            hkcu.open_subkey(format!(r"Software\Classes\{s}\shell\open\command"))
                .and_then(|k| k.get_value::<String, _>(""))
                .map(|v| v.to_lowercase().contains(&me.to_lowercase()))
                .unwrap_or(false)
        })
    }

    /// Where the stock Roblox is installed, if it still is.
    fn stock_player() -> Option<String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let key = hkcu.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\roblox-player").ok()?;
        let dir: String = key.get_value("InstallLocation").ok()?;
        let exe = std::path::Path::new(&dir).join("RobloxPlayerBeta.exe");
        exe.exists().then(|| exe.to_string_lossy().into_owned())
    }

    /// Gives the links back to the stock Roblox (or removes them when it isn't installed).
    pub fn unregister() -> Res<()> {
        match stock_player() {
            Some(stock) => {
                for s in SCHEMES {
                    set_handler(s, &stock, "%1")?;
                }
            }
            None => {
                let hkcu = RegKey::predef(HKEY_CURRENT_USER);
                for s in SCHEMES {
                    let _ = hkcu.delete_subkey_all(format!(r"Software\Classes\{s}"));
                }
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use crate::util::Res;
    pub fn register() -> Res<()> {
        Ok(())
    }
    pub fn is_registered() -> bool {
        false
    }
    pub fn unregister() -> Res<()> {
        Ok(())
    }
}

pub use imp::{is_registered, register, unregister};

/// Is this command-line argument a Roblox launch link?
pub fn is_link(arg: &str) -> bool {
    let a = arg.to_ascii_lowercase();
    a.starts_with("roblox:") || a.starts_with("roblox-player:")
}

#[tauri::command]
pub fn set_link_handler(on: bool) -> Res<bool> {
    if on {
        register()?;
    } else {
        unregister()?;
    }
    Ok(is_registered())
}
