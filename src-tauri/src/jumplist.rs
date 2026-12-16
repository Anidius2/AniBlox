//! The menu on AniBlox's taskbar icon (right click): the last games played, "Play" and "Open
//! AniBlox", like Steam and Discord have. A game there starts through a roblox:// link, which the
//! running AniBlox takes (or a new one starts with it).

use tauri::AppHandle;

/// How many games the menu lists.
const GAMES: usize = 7;

/// Rebuilds the menu from the play history (at start and after every game).
pub fn refresh(_app: &AppHandle) {
    // a test build or `tauri dev` would point the real AniBlox's menu at itself
    if !crate::util::real_install() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut games: Vec<(u64, String, Option<std::path::PathBuf>)> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for h in crate::activity::history() {
            let key = if h.universe_id > 0 { h.universe_id } else { h.place_id };
            if h.place_id == 0 || !seen.insert(key) {
                continue;
            }
            let place = if h.root_place_id > 0 { h.root_place_id } else { h.place_id };
            let ico = crate::shell::game_icon_ico(place, (h.universe_id > 0).then_some(h.universe_id)).await;
            let name = if h.name.is_empty() { format!("Place {place}") } else { h.name.clone() };
            games.push((place, name, ico));
            if games.len() >= GAMES {
                break;
            }
        }
        let ru = crate::hooks::ru();
        // COM wants a thread of its own here (the async workers aren't set up for it)
        let _ = std::thread::spawn(move || {
            if let Err(e) = build(&games, ru) {
                crate::util::log(format!("jump list: {e}"));
            }
        })
        .join();
    });
}

#[cfg(windows)]
fn build(games: &[(u64, String, Option<std::path::PathBuf>)], ru: bool) -> windows::core::Result<()> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, SHStrDupW, ShellLink};

    let exe = std::env::current_exe().map_err(|_| windows::core::Error::from_win32())?;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let item = |title: &str, args: &str, icon: Option<&std::path::Path>| -> windows::core::Result<IShellLinkW> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(exe.as_os_str()))?;
            link.SetArguments(&HSTRING::from(args))?;
            match icon {
                Some(p) => link.SetIconLocation(&HSTRING::from(p.as_os_str()), 0)?,
                None => link.SetIconLocation(&HSTRING::from(exe.as_os_str()), 0)?,
            }
            link.SetDescription(&HSTRING::from(title))?;
            let props: IPropertyStore = link.cast()?;
            // the title must be a plain wide string (VT_LPWSTR): Windows ignores a BSTR here
            let text = SHStrDupW(&HSTRING::from(title))?;
            let value = PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 { vt: VT_LPWSTR, wReserved1: 0, wReserved2: 0, wReserved3: 0, Anonymous: PROPVARIANT_0_0_0 { pwszVal: text } }),
                },
            };
            props.SetValue(&PKEY_Title, &value)?;
            props.Commit()?;
            Ok(link)
        };

        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        let mut slots = 0u32;
        let _removed: IObjectArray = list.BeginList(&mut slots)?;

        if !games.is_empty() {
            let col: IObjectCollection = CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
            for (place, name, ico) in games.iter().take((slots as usize).max(1).min(GAMES)) {
                let link = item(name, &format!("roblox://experiences/start?placeId={place}"), ico.as_deref())?;
                col.AddObject(&link)?;
            }
            let arr: IObjectArray = col.cast()?;
            list.AppendCategory(&HSTRING::from(if ru { "Недавние игры" } else { "Recent games" }), &arr)?;
        }

        let tasks: IObjectCollection = CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
        tasks.AddObject(&item(if ru { "Играть" } else { "Play" }, "--roblox", None)?)?;
        tasks.AddObject(&item(if ru { "Открыть AniBlox" } else { "Open AniBlox" }, "", None)?)?;
        let arr: IObjectArray = tasks.cast()?;
        list.AddUserTasks(&arr)?;
        list.CommitList()?;
    }
    Ok(())
}

#[cfg(not(windows))]
fn build(_games: &[(u64, String, Option<std::path::PathBuf>)], _ru: bool) -> Result<(), String> {
    Ok(())
}
