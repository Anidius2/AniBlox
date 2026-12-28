//! The stock "Roblox Player" shortcuts (desktop, Start menu, pinned to the taskbar) start the
//! stock Roblox directly, past AniBlox and its mods. AniBlox points them at itself instead
//! (`AniBlox.exe --roblox`): same name and Roblox icon, but Roblox starts through AniBlox.
//! The stock installer rewrites them after its updates, so the link guard re-checks them.
//! Turned off, they're given back to the stock Roblox.

#[cfg(windows)]
mod imp {
    use crate::util::Res;
    use std::path::{Path, PathBuf};
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ};
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Programs, FOLDERID_PublicDesktop, IShellLinkW, SHGetKnownFolderPath, ShellLink, KF_FLAG_DEFAULT,
    };

    const NAMES: [&str; 2] = ["Roblox Player.lnk", "Roblox.lnk"];
    /// Marks a shortcut AniBlox rewrote.
    const MARK: &str = "Roblox (AniBlox)";
    const STOCK_EXES: [&str; 2] = ["robloxplayerbeta.exe", "robloxplayerlauncher.exe"];

    fn known(id: &windows::core::GUID) -> Option<PathBuf> {
        unsafe {
            let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
            let s = p.to_string().ok();
            CoTaskMemFree(Some(p.0 as *const _));
            s.map(PathBuf::from)
        }
    }

    /// Every place the stock installer puts a Roblox shortcut, and where people pin it.
    fn candidates() -> Vec<PathBuf> {
        let mut dirs: Vec<PathBuf> = Vec::new();
        dirs.extend(known(&FOLDERID_Desktop));
        dirs.extend(known(&FOLDERID_PublicDesktop));
        if let Some(p) = known(&FOLDERID_Programs) {
            dirs.push(p.join("Roblox"));
            dirs.push(p);
        }
        if let Some(a) = std::env::var_os("APPDATA") {
            let a = PathBuf::from(a);
            dirs.push(a.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"));
            dirs.push(a.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\StartMenu"));
        }
        dirs.iter().flat_map(|d| NAMES.iter().map(move |n| d.join(n))).filter(|p| p.exists()).collect()
    }

    struct Lnk {
        link: IShellLinkW,
        file: IPersistFile,
    }

    fn open(path: &Path) -> Option<Lnk> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let file: IPersistFile = link.cast().ok()?;
            file.Load(&HSTRING::from(path.as_os_str()), STGM_READ).ok()?;
            Some(Lnk { link, file })
        }
    }

    fn target(l: &Lnk) -> String {
        let mut buf = [0u16; 1024];
        unsafe {
            let _ = l.link.GetPath(&mut buf, std::ptr::null_mut(), 0);
        }
        String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(0)])
    }

    fn description(l: &Lnk) -> String {
        let mut buf = [0u16; 260];
        unsafe {
            let _ = l.link.GetDescription(&mut buf);
        }
        String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(0)])
    }

    fn is_stock(target: &str) -> bool {
        let name = Path::new(target).file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        STOCK_EXES.contains(&name.as_str())
    }

    fn me() -> Option<String> {
        std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned())
    }

    /// The Roblox icon: AniBlox's own Roblox client (always there while AniBlox works),
    /// else the stock one, else AniBlox's.
    fn icon(s: &crate::settings::Settings) -> Option<String> {
        // the player's own picture wins
        if let Some(own) = super::own_icon() {
            return Some(own.to_string_lossy().into_owned());
        }
        if let Some(dir) = crate::deploy::installed_dir(s) {
            let exe = dir.join(crate::deploy::EXE);
            if exe.exists() {
                return Some(exe.to_string_lossy().into_owned());
            }
        }
        stock_exe().or_else(me)
    }

    /// The stock Roblox, from its uninstall entry.
    fn stock_exe() -> Option<String> {
        use winreg::enums::HKEY_CURRENT_USER;
        let key = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\roblox-player").ok()?;
        let dir: String = key.get_value("InstallLocation").ok()?;
        let exe = Path::new(&dir).join("RobloxPlayerBeta.exe");
        exe.exists().then(|| exe.to_string_lossy().into_owned())
    }

    fn write(l: &Lnk, path: &Path, program: &str, args: &str, icon: &str, desc: &str) -> bool {
        unsafe {
            let dir = Path::new(program).parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            l.link.SetPath(&HSTRING::from(program)).is_ok()
                && l.link.SetArguments(&HSTRING::from(args)).is_ok()
                && l.link.SetWorkingDirectory(&HSTRING::from(dir)).is_ok()
                && l.link.SetIconLocation(&HSTRING::from(icon), 0).is_ok()
                && l.link.SetDescription(&HSTRING::from(desc)).is_ok()
                && l.file.Save(PCWSTR(HSTRING::from(path.as_os_str()).as_ptr()), true).is_ok()
        }
    }

    /// Points stock Roblox shortcuts at AniBlox; refreshes ours if the icon moved.
    /// Shortcuts that can't be written (the public desktop without admin rights) are skipped.
    pub fn take(s: &crate::settings::Settings) -> Res<usize> {
        let Some(me) = me() else { return Ok(0) };
        let Some(icon) = icon(s) else { return Ok(0) };
        let mut n = 0;
        for path in candidates() {
            let Some(l) = open(&path) else { continue };
            let t = target(&l);
            let ours = t.eq_ignore_ascii_case(&me);
            // another AniBlox (an older install, a test build) took it before: it becomes ours
            let other_aniblox = !ours && Path::new(&t).file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case("aniblox.exe")).unwrap_or(false);
            if !(is_stock(&t) || ours || other_aniblox) {
                continue; // someone else's shortcut named Roblox: leave it
            }
            if ours && description(&l) == MARK && current_icon(&l).eq_ignore_ascii_case(&icon) {
                continue;
            }
            if write(&l, &path, &me, "--roblox", &icon, MARK) {
                n += 1;
            }
        }
        Ok(n)
    }

    fn current_icon(l: &Lnk) -> String {
        let mut buf = [0u16; 1024];
        let mut idx = 0i32;
        unsafe {
            let _ = l.link.GetIconLocation(&mut buf, &mut idx);
        }
        String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(0)])
    }

    /// Gives our shortcuts back to the stock Roblox (removes them if it's gone).
    pub fn give_back() -> Res<usize> {
        let Some(me) = me() else { return Ok(0) };
        give_back_from(&me)
    }

    /// The same for shortcuts that point at a given AniBlox (the uninstaller runs from a copy).
    pub fn give_back_from(me: &str) -> Res<usize> {
        let stock = stock_exe();
        let mut n = 0;
        for path in candidates() {
            let Some(l) = open(&path) else { continue };
            if !target(&l).eq_ignore_ascii_case(me) {
                continue;
            }
            let done = match &stock {
                Some(s) => write(&l, &path, s, "", s, "Roblox"),
                None => {
                    drop(l);
                    std::fs::remove_file(&path).is_ok()
                }
            };
            if done {
                n += 1;
            }
        }
        Ok(n)
    }

    /// The Roblox icon as a PNG (for the "default" preview in the launcher): taken from the Roblox
    /// client itself — AniBlox's, else the stock one — at 256 px.
    pub fn roblox_icon_png(s: &crate::settings::Settings) -> Option<Vec<u8>> {
        use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ};
        use windows::Win32::UI::Shell::SHDefExtractIconW;
        use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};
        let exe = crate::deploy::installed_dir(s).map(|d| d.join(crate::deploy::EXE)).filter(|e| e.exists()).map(|e| e.to_string_lossy().into_owned()).or_else(stock_exe)?;
        unsafe {
            let mut big = HICON::default();
            SHDefExtractIconW(&HSTRING::from(exe.as_str()), 0, 0, Some(&mut big), None, 256).ok().ok()?;
            if big.is_invalid() {
                return None;
            }
            let mut info = ICONINFO::default();
            let got = GetIconInfo(big, &mut info).is_ok();
            let mut out = None;
            if got && !info.hbmColor.is_invalid() {
                let mut bm = BITMAP::default();
                if GetObjectW(HGDIOBJ(info.hbmColor.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) != 0 && bm.bmWidth > 0 && bm.bmHeight > 0 {
                    let (w, h) = (bm.bmWidth, bm.bmHeight);
                    let mut bmi = BITMAPINFO::default();
                    bmi.bmiHeader = BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h, // top-down rows
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    };
                    let mut px = vec![0u8; (w * h * 4) as usize];
                    let dc = CreateCompatibleDC(None);
                    let rows = GetDIBits(dc, info.hbmColor, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut bmi, DIB_RGB_COLORS);
                    let _ = DeleteDC(dc);
                    if rows == h {
                        let no_alpha = px.chunks(4).all(|p| p[3] == 0);
                        for p in px.chunks_mut(4) {
                            p.swap(0, 2); // BGRA → RGBA
                            if no_alpha {
                                p[3] = 255;
                            }
                        }
                        if let Some(img) = image::RgbaImage::from_raw(w as u32, h as u32, px) {
                            let mut png = std::io::Cursor::new(Vec::new());
                            if img.write_to(&mut png, image::ImageFormat::Png).is_ok() {
                                out = Some(png.into_inner());
                            }
                        }
                    }
                }
            }
            if got {
                let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
                let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
            }
            let _ = DestroyIcon(big);
            out
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use crate::util::Res;
    pub fn take(_s: &crate::settings::Settings) -> Res<usize> {
        Ok(0)
    }
    pub fn give_back() -> Res<usize> {
        Ok(0)
    }
    pub fn give_back_from(_me: &str) -> Res<usize> {
        Ok(0)
    }
    pub fn roblox_icon_png(_s: &crate::settings::Settings) -> Option<Vec<u8>> {
        None
    }
}

pub use imp::{give_back, give_back_from, take};

/// The usual Roblox icon (PNG, base64) for the "default" preview, taken from the Roblox client.
#[tauri::command]
pub async fn shortcut_default_icon(store: tauri::State<'_, crate::settings::SettingsStore>) -> Result<Option<String>, ()> {
    use base64::Engine;
    let s = store.get();
    Ok(tauri::async_runtime::spawn_blocking(move || imp::roblox_icon_png(&s)).await.ok().flatten().map(|png| base64::engine::general_purpose::STANDARD.encode(png)))
}

/// The player's own picture for the Roblox shortcut (an .ico AniBlox made from their image).
pub fn own_icon() -> Option<std::path::PathBuf> {
    let rd = std::fs::read_dir(crate::mods::assets_dir()).ok()?;
    rd.flatten().map(|e| e.path()).find(|p| {
        let n = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        n.starts_with("shortcut-") && n.ends_with(".ico")
    })
}

/// Sets (PNG, already square, from the launcher) or clears the shortcut picture, then
/// refreshes the shortcuts. A new file name each time: Windows caches icons by path.
#[tauri::command]
pub fn shortcut_icon_set(store: tauri::State<'_, crate::settings::SettingsStore>, png: Option<String>) -> crate::util::Res<Option<String>> {
    use crate::util::Ctx;
    use base64::Engine;
    let dir = crate::mods::assets_dir();
    std::fs::create_dir_all(&dir).ctx("Папка AniBlox")?;
    if let Some(old) = own_icon() {
        let _ = std::fs::remove_file(old);
    }
    let _ = std::fs::remove_file(dir.join("shortcut.png"));
    if let Some(b64) = png {
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|_| "Картинка не читается")?;
        if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
            return Err("Нужна PNG-картинка".into());
        }
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 256 || h > 256 || w == 0 || h == 0 {
            return Err("Картинка должна быть до 256×256".into());
        }
        // an .ico with one PNG image inside (Windows Vista and newer read these)
        let mut ico = Vec::with_capacity(22 + bytes.len());
        ico.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
        ico.push(if w == 256 { 0 } else { w as u8 });
        ico.push(if h == 256 { 0 } else { h as u8 });
        ico.extend_from_slice(&[0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        ico.extend_from_slice(&22u32.to_le_bytes());
        ico.extend_from_slice(&bytes);
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        std::fs::write(dir.join(format!("shortcut-{stamp}.ico")), &ico).ctx("Иконка")?;
        std::fs::write(dir.join("shortcut.png"), &bytes).ctx("Иконка")?;
    }
    let s = store.get();
    if s.handle_links {
        let _ = take(&s);
    }
    Ok(shortcut_icon_get())
}

/// The player's picture (PNG, base64) for the launcher, if there is one.
#[tauri::command]
pub fn shortcut_icon_get() -> Option<String> {
    use base64::Engine;
    let png = std::fs::read(crate::mods::assets_dir().join("shortcut.png")).ok()?;
    own_icon()?;
    Some(base64::engine::general_purpose::STANDARD.encode(png))
}
