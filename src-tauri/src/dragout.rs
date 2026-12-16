//! A game carried out of the launcher window, the way Chrome carries a link: the drag holds the
//! game's web link (Discord and other apps paste it) and a virtual shortcut file (the desktop or a
//! folder makes a shortcut that starts the game through AniBlox).

#[cfg(windows)]
pub fn start(hwnd: isize, place_id: u64, name: &str, ico: Option<&std::path::Path>) -> bool {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HGLOBAL, HWND};
    use windows::Win32::System::Com::{IDataObject, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL};
    use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Ole::{OleInitialize, DROPEFFECT_COPY, DROPEFFECT_LINK, IDropSource};
    use windows::Win32::UI::Shell::{SHCreateDataObject, SHDoDragDrop, FD_LINKUI, FILEDESCRIPTORW, FILEGROUPDESCRIPTORW};

    let web = format!("https://www.roblox.com/games/{place_id}");
    // what the desktop gets: a shortcut that starts the game (through AniBlox), with its icon
    let mut file = format!("[InternetShortcut]\r\nURL=roblox://experiences/start?placeId={place_id}\r\n");
    if let Some(i) = ico {
        file.push_str(&format!("IconIndex=0\r\nIconFile={}\r\n", i.display()));
    }
    let file_name = crate::shell::shortcut_file_name(name);

    unsafe {
        let _ = OleInitialize(None);
        let Ok(data) = SHCreateDataObject::<_, IDataObject>(None, None, None::<&IDataObject>) else { return false };

        let put = |format: u16, index: i32, bytes: &[u8]| -> bool {
            let Ok(h) = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)) else { return false };
            let p = GlobalLock(h);
            if p.is_null() {
                return false;
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), p as *mut u8, bytes.len());
            let _ = GlobalUnlock(h);
            let fmt = FORMATETC { cfFormat: format, ptd: std::ptr::null_mut(), dwAspect: DVASPECT_CONTENT.0, lindex: index, tymed: TYMED_HGLOBAL.0 as u32 };
            let medium = STGMEDIUM { tymed: TYMED_HGLOBAL.0 as u32, u: STGMEDIUM_0 { hGlobal: HGLOBAL(h.0) }, pUnkForRelease: std::mem::ManuallyDrop::new(None) };
            data.SetData(&fmt, &medium, true).is_ok()
        };
        let reg = |n: &str| RegisterClipboardFormatW(PCWSTR(HSTRING::from(n).as_ptr())) as u16;
        let wide = |s: &str| -> Vec<u8> { s.encode_utf16().chain([0]).flat_map(|u| u.to_le_bytes()).collect() };

        // the link: Discord, browsers and text fields take this
        put(13 /* CF_UNICODETEXT */, -1, &wide(&web));
        put(reg("UniformResourceLocatorW"), -1, &wide(&web));
        let mut ansi = web.clone().into_bytes();
        ansi.push(0);
        put(reg("UniformResourceLocator"), -1, &ansi);

        // the shortcut: Explorer and the desktop make a file of this
        let mut group = FILEGROUPDESCRIPTORW { cItems: 1, ..Default::default() };
        let mut d = FILEDESCRIPTORW { dwFlags: FD_LINKUI.0 as u32, ..Default::default() };
        for (i, u) in file_name.encode_utf16().take(259).enumerate() {
            d.cFileName[i] = u;
        }
        group.fgd[0] = d;
        let raw = std::slice::from_raw_parts(&group as *const _ as *const u8, std::mem::size_of::<FILEGROUPDESCRIPTORW>());
        put(reg("FileGroupDescriptorW"), -1, raw);
        put(reg("FileContents"), 0, file.as_bytes());

        // the game's icon under the cursor while it's carried
        if let Some(i) = ico {
            drag_image(&data, i);
        }
        SHDoDragDrop(Some(HWND(hwnd as *mut core::ffi::c_void)), &data, None::<&IDropSource>, DROPEFFECT_COPY | DROPEFFECT_LINK)
            .map(|e| e.0 != 0)
            .unwrap_or(false)
    }
}

/// The icon (a PNG inside the cached .ico) as the picture that follows the cursor.
#[cfg(windows)]
unsafe fn drag_image(data: &windows::Win32::System::Com::IDataObject, ico: &std::path::Path) {
    use windows::Win32::Foundation::{COLORREF, POINT, SIZE};
    use windows::Win32::Graphics::Gdi::{CreateDIBSection, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{CLSID_DragDropHelper, IDragSourceHelper, SHDRAGIMAGE};
    let Ok(bytes) = std::fs::read(ico) else { return };
    // our .ico: 6-byte header, one 16-byte entry, then the PNG
    if bytes.len() < 30 || &bytes[22..26] != b"\x89PNG" {
        return;
    }
    let Ok(img) = tauri::image::Image::from_bytes(&bytes[22..]) else { return };
    let (sw, sh) = (img.width() as usize, img.height() as usize);
    let rgba = img.rgba();
    const S: usize = 96;
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: S as i32, biHeight: -(S as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
        ..Default::default()
    };
    let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
    let Ok(bmp) = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) else { return };
    if bits.is_null() {
        return;
    }
    let out = std::slice::from_raw_parts_mut(bits as *mut u8, S * S * 4);
    // shrink by averaging, with rounded corners; premultiplied BGRA is what Windows wants
    for y in 0..S {
        for x in 0..S {
            let (x0, x1) = (x * sw / S, ((x + 1) * sw / S).max(x * sw / S + 1));
            let (y0, y1) = (y * sh / S, ((y + 1) * sh / S).max(y * sh / S + 1));
            let (mut r, mut g, mut b, mut a, mut n) = (0u32, 0u32, 0u32, 0u32, 0u32);
            for yy in y0..y1.min(sh) {
                for xx in x0..x1.min(sw) {
                    let i = (yy * sw + xx) * 4;
                    r += rgba[i] as u32;
                    g += rgba[i + 1] as u32;
                    b += rgba[i + 2] as u32;
                    a += rgba[i + 3] as u32;
                    n += 1;
                }
            }
            let n = n.max(1);
            let rad = 20.0f32;
            let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
            let cx = fx.clamp(rad, S as f32 - rad);
            let cy = fy.clamp(rad, S as f32 - rad);
            let edge = (rad - ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt() + 0.5).clamp(0.0, 1.0);
            let alpha = (a / n) as f32 / 255.0 * edge;
            let o = (y * S + x) * 4;
            out[o] = ((b / n) as f32 * alpha) as u8;
            out[o + 1] = ((g / n) as f32 * alpha) as u8;
            out[o + 2] = ((r / n) as f32 * alpha) as u8;
            out[o + 3] = (alpha * 255.0) as u8;
        }
    }
    let Ok(helper) = CoCreateInstance::<_, IDragSourceHelper>(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER) else { return };
    let shdi = SHDRAGIMAGE { sizeDragImage: SIZE { cx: S as i32, cy: S as i32 }, ptOffset: POINT { x: S as i32 / 2, y: S as i32 / 2 }, hbmpDragImage: bmp, crColorKey: COLORREF(0xFFFF_FFFF) };
    // the helper takes the bitmap over (frees it)
    let _ = helper.InitializeFromBitmap(&shdi, data);
}
