//! Looking at Roblox processes from the outside. AniBlox never opens a handle to the Roblox
//! process (Hyperion dislikes long-held handles); it only reads the system process list and the
//! list of windows, the same way Task Manager does.

pub const ROBLOX_EXE: &str = "RobloxPlayerBeta.exe";

#[cfg(windows)]
mod imp {
    use super::ROBLOX_EXE;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible};

    /// Process ids of every running Roblox player.
    pub fn roblox_pids() -> Vec<u32> {
        pids_of(ROBLOX_EXE)
    }

    /// Process ids of every running process with this exe name.
    pub fn pids_of(exe: &str) -> Vec<u32> {
        let mut out = Vec::new();
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
            let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut entry).is_ok() {
                loop {
                    let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    if name.eq_ignore_ascii_case(exe) {
                        out.push(entry.th32ProcessID);
                    }
                    if Process32NextW(snap, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
        out
    }

    struct Search {
        pid: u32,
        found: bool,
        hwnd: HWND,
        /// only the game window itself: titled "Roblox" and not tiny
        main: bool,
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam.0 as *mut Search);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == search.pid && IsWindowVisible(hwnd).as_bool() && (!search.main || is_game_window(hwnd)) {
            search.found = true;
            search.hwnd = hwnd;
            return BOOL(0); // stop
        }
        BOOL(1)
    }

    /// Whether the process already shows a window.
    #[allow(dead_code)]
    pub fn has_window(pid: u32) -> bool {
        let mut search = Search { pid, found: false, hwnd: HWND::default(), main: false };
        unsafe {
            let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize));
        }
        search.found
    }

    unsafe fn is_game_window(hwnd: HWND) -> bool {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, GetWindowTextW};
        let mut buf = [0u16; 64];
        let n = GetWindowTextW(hwnd, &mut buf);
        let title = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        let mut r = RECT::default();
        let _ = GetWindowRect(hwnd, &mut r);
        title.starts_with("Roblox") && (r.right - r.left) > 300 && (r.bottom - r.top) > 200
    }

    struct Titles {
        pid: u32,
        out: Vec<String>,
    }

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        use windows::Win32::UI::WindowsAndMessaging::GetWindowTextW;
        let t = &mut *(lparam.0 as *mut Titles);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == t.pid && IsWindowVisible(hwnd).as_bool() {
            let mut buf = [0u16; 512];
            let n = GetWindowTextW(hwnd, &mut buf);
            if n > 0 {
                t.out.push(String::from_utf16_lossy(&buf[..n as usize]));
            }
        }
        BOOL(1)
    }

    /// Titles of the visible windows of a process.
    pub fn window_titles(pid: u32) -> Vec<String> {
        let mut t = Titles { pid, out: Vec::new() };
        unsafe {
            let _ = EnumWindows(Some(collect), LPARAM(&mut t as *mut Titles as isize));
        }
        t.out
    }

    /// Lets a freshly started process take the foreground for its first window (AniBlox can
    /// hand this right over only while it is in front itself).
    pub fn allow_foreground(pid: u32) {
        unsafe {
            let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid);
        }
    }

    /// The game window of the process, once Roblox shows it.
    pub fn has_game_window(pid: u32) -> bool {
        let mut search = Search { pid, found: false, hwnd: HWND::default(), main: true };
        unsafe {
            let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize));
        }
        search.found
    }

    /// Brings the process's window to the front. Windows lets a background program do that only
    /// right after a key press, so an Alt tap (with no effect of its own) comes first.
    pub fn bring_to_front(pid: u32) {
        use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_MENU};
        use windows::Win32::UI::WindowsAndMessaging::{IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE};
        let mut search = Search { pid, found: false, hwnd: HWND::default(), main: true };
        unsafe {
            let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize));
            if !search.found {
                return;
            }
            if IsIconic(search.hwnd).as_bool() {
                let _ = ShowWindow(search.hwnd, SW_RESTORE);
            }
            keybd_event(VK_MENU.0 as u8, 0, KEYBD_EVENT_FLAGS(0), 0);
            keybd_event(VK_MENU.0 as u8, 0, KEYEVENTF_KEYUP, 0);
            let _ = SetForegroundWindow(search.hwnd);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn roblox_pids() -> Vec<u32> {
        Vec::new()
    }
    pub fn pids_of(_exe: &str) -> Vec<u32> {
        Vec::new()
    }
    pub fn window_titles(_pid: u32) -> Vec<String> {
        Vec::new()
    }
    #[allow(dead_code)]
    pub fn has_window(_pid: u32) -> bool {
        true
    }
    pub fn bring_to_front(_pid: u32) {}
    pub fn allow_foreground(_pid: u32) {}
    pub fn has_game_window(_pid: u32) -> bool {
        true
    }
}

pub use imp::{allow_foreground, bring_to_front, has_game_window, pids_of, roblox_pids, window_titles};

pub fn roblox_running() -> bool {
    !roblox_pids().is_empty()
}
