//! Desktop shortcut for a game: a .url file that opens roblox://experiences/start?placeId=…
//! (which goes to AniBlox), with the game's icon converted to .ico.

use crate::util::{data_dir, Ctx, Res};
use std::path::PathBuf;
use std::time::Duration;

#[cfg(windows)]
fn desktop() -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    unsafe {
        let p = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s.map(PathBuf::from)
    }
}

#[cfg(not(windows))]
fn desktop() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Desktop"))
}

/// A PNG wrapped into an .ico (Windows reads PNG-compressed icons since Vista).
fn png_to_ico(png: &[u8]) -> Vec<u8> {
    let mut ico = vec![0, 0, 1, 0, 1, 0];
    ico.extend_from_slice(&[0, 0, 0, 0]); // 256×256 is written as 0×0, no palette, reserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // planes
    ico.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
    ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes()); // data offset
    ico.extend_from_slice(png);
    ico
}

fn safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && !c.is_control())
        .collect();
    let t = cleaned.trim().trim_end_matches('.').trim();
    if t.is_empty() { "Roblox game".into() } else { t.chars().take(60).collect() }
}

/// The game's icon as an .ico in AniBlox's folder (downloaded once): for shortcuts and the taskbar menu.
pub async fn game_icon_ico(place_id: u64, universe_id: Option<u64>) -> Option<std::path::PathBuf> {
    let icons = data_dir().join("Shortcuts");
    std::fs::create_dir_all(&icons).ok()?;
    let ico_path = icons.join(format!("{place_id}.ico"));
    if ico_path.exists() {
        return Some(ico_path);
    }
    // the game's icon, 256×256
    let client = crate::deploy::http();
    let universe = match universe_id {
        Some(u) if u > 0 => Some(u),
        _ => crate::games::game_info(place_id).await.ok().map(|g| g.universe_id),
    }?;
    let v: serde_json::Value = client
        .get(format!("https://thumbnails.roblox.com/v1/games/icons?universeIds={universe}&size=256x256&format=Png&isCircular=false"))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let url = v["data"][0]["imageUrl"].as_str()?.to_string();
    let bytes = client.get(url).timeout(Duration::from_secs(15)).send().await.ok()?.bytes().await.ok()?;
    if !bytes.starts_with(b"\x89PNG") {
        return None;
    }
    std::fs::write(&ico_path, png_to_ico(&bytes)).ok()?;
    Some(ico_path)
}

/// An internet shortcut (.url) that starts the game through roblox:// (so through AniBlox).
pub fn url_shortcut(place_id: u64, ico: Option<&std::path::Path>) -> Vec<u8> {
    let mut text = format!("[InternetShortcut]\r\nURL=roblox://experiences/start?placeId={place_id}\r\n");
    if let Some(ico) = ico {
        text.push_str(&format!("IconIndex=0\r\nIconFile={}\r\n", ico.display()));
    }
    // UTF-16 with BOM: Windows reads it correctly even with non-Latin user names in the path
    let mut bytes = vec![0xFF, 0xFE];
    for u in text.encode_utf16() {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    bytes
}

pub fn shortcut_file_name(name: &str) -> String {
    format!("{}.url", safe_name(name))
}

#[tauri::command]
pub async fn create_shortcut(place_id: u64, name: String, universe_id: Option<u64>) -> Res<String> {
    let dir = desktop().ok_or("Рабочий стол не найден")?;
    std::fs::create_dir_all(data_dir().join("Shortcuts")).ctx("Папка значков")?;
    let ico = game_icon_ico(place_id, universe_id).await;
    let file = dir.join(shortcut_file_name(&name));
    std::fs::write(&file, url_shortcut(place_id, ico.as_deref())).ctx("Не удалось создать ярлык")?;
    Ok(file.to_string_lossy().into_owned())
}

/// A game carried out of the window (the mouse button still held): Windows takes over the drag.
/// Let go in Discord or a text field: the game's link; on the desktop or in a folder: its shortcut.
#[tauri::command]
pub async fn drag_out_game(window: tauri::WebviewWindow, place_id: u64, name: String, universe_id: Option<u64>) -> Res<bool> {
    // the icon only if it's already here: the drag can't wait for a download (it gets fetched for next time)
    let cached = data_dir().join("Shortcuts").join(format!("{place_id}.ico"));
    let ico = cached.exists().then_some(cached);
    if ico.is_none() {
        tauri::async_runtime::spawn(async move {
            let _ = game_icon_ico(place_id, universe_id).await;
        });
    }
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        let hwnd = window.hwnd().map(|h| h.0 as isize).ctx("Перетаскивание")?;
        window
            .run_on_main_thread(move || {
                // the drag is modal here, on the window's own thread, until the mouse is let go
                let _ = tx.send(crate::dragout::start(hwnd, place_id, &name, ico.as_deref()));
            })
            .ctx("Перетаскивание")?;
        return Ok(tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(false)).await.unwrap_or(false));
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(safe_name("[DAY 8 🎁] Adopt Me!"), "[DAY 8 🎁] Adopt Me!");
        assert_eq!(safe_name("a/b:c?"), "abc");
        assert_eq!(safe_name("  ..."), "Roblox game");
        assert_eq!(&png_to_ico(b"x")[..6], &[0, 0, 1, 0, 1, 0]);
    }
}

/// Puts text on the clipboard.
pub fn copy_text(text: &str) -> Res<()> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{HANDLE, HGLOBAL};
        use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
        use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
        use windows::Win32::System::Ole::CF_UNICODETEXT;
        let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        OpenClipboard(None).map_err(|_| "Буфер обмена занят".to_string())?;
        let result = (|| -> Res<()> {
            EmptyClipboard().map_err(|_| "Буфер обмена".to_string())?;
            let mem: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2).map_err(|_| "Буфер обмена".to_string())?;
            let ptr = GlobalLock(mem) as *mut u16;
            if ptr.is_null() {
                return Err("Буфер обмена".into());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(mem);
            // the clipboard owns the memory from here on
            SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(mem.0))).map_err(|_| "Буфер обмена".to_string())?;
            Ok(())
        })();
        let _ = CloseClipboard();
        result
    }
    #[cfg(not(windows))]
    {
        let _ = text;
        Err("Только для Windows".into())
    }
}

/// Text on the clipboard, for "Paste" in AniBlox's own menu of text fields.
#[tauri::command]
pub fn clipboard_text() -> Option<String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::HGLOBAL;
        use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
        use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
        use windows::Win32::System::Ole::CF_UNICODETEXT;
        OpenClipboard(None).ok()?;
        let text = (|| {
            let h = GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?;
            let mem = HGLOBAL(h.0);
            let ptr = GlobalLock(mem) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let mut len = 0;
            while *ptr.add(len) != 0 {
                len += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
            let _ = GlobalUnlock(mem);
            Some(s)
        })();
        let _ = CloseClipboard();
        text
    }
    #[cfg(not(windows))]
    None
}

/// Mutes or unmutes the sounds of one Roblox process in the Windows volume mixer.
/// Returns how many of its sound sessions were found (0 = it hasn't played anything yet).
pub fn set_mute_for(pid: u32, mute: bool) -> usize {
    #[cfg(windows)]
    unsafe {
        let Ok(list) = sessions_of(&[pid]) else { return 0 };
        for v in &list {
            let _ = v.SetMute(mute, std::ptr::null());
        }
        list.len()
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, mute);
        0
    }
}

/// Volume controls of the sound sessions that belong to these processes.
#[cfg(windows)]
unsafe fn sessions_of(pids: &[u32]) -> Res<Vec<windows::Win32::Media::Audio::ISimpleAudioVolume>> {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let err = |_| "Микшер громкости".to_string();
    let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(err)?;
    let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).map_err(err)?;
    let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).map_err(err)?;
    let sessions = manager.GetSessionEnumerator().map_err(err)?;
    let mut out = Vec::new();
    for i in 0..sessions.GetCount().map_err(err)? {
        let Ok(control) = sessions.GetSession(i) else { continue };
        let Ok(c2) = control.cast::<IAudioSessionControl2>() else { continue };
        if c2.GetProcessId().map(|p| pids.contains(&p)).unwrap_or(false) {
            if let Ok(v) = control.cast::<ISimpleAudioVolume>() {
                out.push(v);
            }
        }
    }
    Ok(out)
}

/// Mutes or unmutes Roblox in the Windows volume mixer (Roblox's own volume stays as it is).
/// Some(true) = now muted, Some(false) = now playing, None = Roblox has no sound right now.
pub fn toggle_roblox_mute() -> Res<Option<bool>> {
    #[cfg(windows)]
    unsafe {
        let pids = crate::procs::roblox_pids();
        if pids.is_empty() {
            return Ok(None);
        }
        let volumes = sessions_of(&pids)?;
        let Some(first) = volumes.first() else { return Ok(None) };
        let mute = !first.GetMute().map_err(|_| "Микшер громкости".to_string())?.as_bool();
        for v in &volumes {
            let _ = v.SetMute(mute, std::ptr::null());
        }
        Ok(Some(mute))
    }
    #[cfg(not(windows))]
    Ok(None)
}
