//! One AniBlox at a time, also across administrator rights. The single-instance plugin finds a
//! running AniBlox by a named lock, but a lock made by an AniBlox started "as administrator" can't
//! be opened by a normal one (and the other way round): Windows answers "access denied", the
//! plugin takes that for "nobody is running", and a second launcher opens. This lock can be
//! opened by both, and the running one accepts the hand-over message from either.

/// True when another AniBlox is already running: the arguments (a link, `--roblox`) were handed
/// to it and this start should end. Call before the app is built.
#[cfg(windows)]
pub fn another_running(id: &str) -> bool {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS};
    use windows::Win32::Security::{InitializeSecurityDescriptor, SetSecurityDescriptorDacl, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, SECURITY_DESCRIPTOR};
    use windows::Win32::System::Threading::CreateMutexW;
    unsafe {
        // no access list: every AniBlox of this user can open it, with or without admin rights
        let mut sd = SECURITY_DESCRIPTOR::default();
        let psd = PSECURITY_DESCRIPTOR(&mut sd as *mut _ as *mut core::ffi::c_void);
        let _ = InitializeSecurityDescriptor(psd, 1);
        let _ = SetSecurityDescriptorDacl(psd, true, None, false);
        let sa = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: psd.0, bInheritHandle: false.into() };
        let made = CreateMutexW(Some(&sa), false, &HSTRING::from(format!("{id}-one")));
        let err = GetLastError();
        match made {
            // the first one: the lock stays held until AniBlox closes
            // (the handle is never closed: Windows frees it when AniBlox ends)
            Ok(_) if err != ERROR_ALREADY_EXISTS => false,
            Ok(_) => {
                hand_over(id);
                true
            }
            // made by an AniBlox with other rights: it is running all the same
            Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => {
                hand_over(id);
                true
            }
            Err(_) => false,
        }
    }
}

#[cfg(not(windows))]
pub fn another_running(_id: &str) -> bool {
    false
}

/// Sends this start's arguments to the running AniBlox, the way the single-instance plugin does
/// (its window and message format), so a link or the Roblox shortcut still works.
#[cfg(windows)]
fn hand_over(id: &str) {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, FindWindowW, GetWindowThreadProcessId, SendMessageTimeoutW, SMTO_NORMAL, WM_COPYDATA};
    unsafe {
        // the running one may still be starting: its window comes a moment after its lock
        let mut hwnd = None;
        for _ in 0..80 {
            if let Ok(h) = FindWindowW(&HSTRING::from(format!("{id}-sic")), &HSTRING::from(format!("{id}-siw"))) {
                if !h.is_invalid() {
                    hwnd = Some(h);
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        let Some(hwnd) = hwnd else { return };
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != 0 {
            let _ = AllowSetForegroundWindow(pid);
        }
        let mut data = std::env::current_dir().unwrap_or_default().to_string_lossy().into_owned();
        for a in std::env::args_os() {
            data.push('\0');
            data.push_str(&a.to_string_lossy());
        }
        let bytes = data.as_bytes();
        // 1543: the plugin's "cwd and arguments separated by NUL"
        let cds = COPYDATASTRUCT { dwData: 1543, cbData: bytes.len() as u32, lpData: bytes.as_ptr() as *mut _ };
        let _ = SendMessageTimeoutW(hwnd, WM_COPYDATA, WPARAM(0), LPARAM(&cds as *const _ as isize), SMTO_NORMAL, 10_000, None);
    }
}

/// The running AniBlox takes the hand-over message also from a start with fewer rights
/// (Windows blocks messages from a normal program to one started as administrator otherwise).
#[cfg(windows)]
pub fn accept_from_all(id: &str) {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{ChangeWindowMessageFilterEx, FindWindowW, MSGFLT_ALLOW, WM_COPYDATA};
    unsafe {
        if let Ok(h) = FindWindowW(&HSTRING::from(format!("{id}-sic")), &HSTRING::from(format!("{id}-siw"))) {
            if !h.is_invalid() {
                let _ = ChangeWindowMessageFilterEx(h, WM_COPYDATA, MSGFLT_ALLOW, None);
            }
        }
    }
}

#[cfg(not(windows))]
pub fn accept_from_all(_id: &str) {}
