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

    /// Where the process's exe is (None when Windows won't say).
    pub fn exe_path(pid: u32) -> Option<std::path::PathBuf> {
        use windows::core::PWSTR;
        use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(h);
            ok.then(|| std::path::PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])))
        }
    }

    /// The process's command line (None when Windows won't say).
    pub fn command_line(pid: u32) -> Option<String> {
        use windows::Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS};
        use windows::Win32::Foundation::UNICODE_STRING;
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            // ProcessCommandLineInformation (60): a UNICODE_STRING followed by its text
            let mut buf = vec![0u64; 1024];
            let mut got = 0u32;
            let st = NtQueryInformationProcess(h, PROCESSINFOCLASS(60), buf.as_mut_ptr() as *mut _, (buf.len() * 8) as u32, &mut got);
            let _ = CloseHandle(h);
            if st.is_err() {
                return None;
            }
            let us = &*(buf.as_ptr() as *const UNICODE_STRING);
            if us.Buffer.is_null() {
                return None;
            }
            let text = std::slice::from_raw_parts(us.Buffer.0, us.Length as usize / 2);
            Some(String::from_utf16_lossy(text))
        }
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
        // a minimized window reports a tiny size off screen: it is still the game, just minimized
        let minimized = windows::Win32::UI::WindowsAndMessaging::IsIconic(hwnd).as_bool();
        title.starts_with("Roblox") && (minimized || ((r.right - r.left) > 300 && (r.bottom - r.top) > 200))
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
    pub fn exe_path(_pid: u32) -> Option<std::path::PathBuf> {
        None
    }
    pub fn command_line(_pid: u32) -> Option<String> {
        None
    }
}

pub use imp::{allow_foreground, bring_to_front, command_line, exe_path, has_game_window, pids_of, roblox_pids, window_titles};

pub fn roblox_running() -> bool {
    !roblox_pids().is_empty()
}

/// Roblox shows a game window right now (not just sitting in the tray).
pub fn roblox_playing() -> bool {
    roblox_pids().into_iter().any(has_game_window)
}

/// Ends one Roblox process (like "End task").
/// Pids AniBlox closed itself (Roblox left in the tray): their exit isn't a crash.
static ENDED: std::sync::Mutex<Vec<u32>> = std::sync::Mutex::new(Vec::new());
pub fn ended_by_us(pid: u32) -> bool {
    ENDED.lock().map(|l| l.contains(&pid)).unwrap_or(false)
}

/// A handle kept on a running Roblox, to learn how it ended (its exit code) once it's gone.
pub struct Watched(isize);

impl Watched {
    pub fn open(pid: u32) -> Option<Self> {
        #[cfg(windows)]
        unsafe {
            use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
            return OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok().map(|h| Watched(h.0 as isize));
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
            None
        }
    }

    /// The exit code, once the process has ended (None while it runs).
    pub fn exit_code(&self) -> Option<u32> {
        #[cfg(windows)]
        unsafe {
            use windows::Win32::Foundation::HANDLE;
            use windows::Win32::System::Threading::GetExitCodeProcess;
            let mut code = 0u32;
            GetExitCodeProcess(HANDLE(self.0 as *mut core::ffi::c_void), &mut code).ok()?;
            // 259 = STILL_ACTIVE
            return (code != 259).then_some(code);
        }
        #[cfg(not(windows))]
        None
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(windows::Win32::Foundation::HANDLE(self.0 as *mut core::ffi::c_void));
        }
    }
}

pub fn end(pid: u32) {
    if let Ok(mut l) = ENDED.lock() {
        l.push(pid);
        if l.len() > 50 {
            l.remove(0);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]).creation_flags(0x0800_0000).status();
    }
    #[cfg(not(windows))]
    let _ = pid;
}
