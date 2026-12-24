//! While Roblox runs: its process priority, a periodic trim of its memory, and the player's own
//! programs started next to it (ReShade, overlays, recorders…) — all off unless set in Settings.
//! Only standard Windows calls on the process from outside (as Task Manager does); nothing
//! touches the game itself.

use crate::settings::{Companion, SettingsStore};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Programs started for the current Roblox run, closed with it when asked.
fn started() -> &'static Mutex<Vec<(u32, bool)>> {
    static S: std::sync::OnceLock<Mutex<Vec<(u32, bool)>>> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

/// Roblox just started: the player's programs, then the priority.
pub fn roblox_started(app: &AppHandle) {
    let s = app.state::<SettingsStore>().get();
    for c in s.companions.iter().filter(|c| c.on && !c.path.is_empty()) {
        // already running (left open from the last game): not a second copy
        let exe = std::path::Path::new(&c.path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !exe.is_empty() && !crate::procs::pids_of(&exe).is_empty() {
            continue;
        }
        if let Some(pid) = run(c) {
            if let Ok(mut l) = started().lock() {
                l.push((pid, c.close_with));
            }
        }
    }
    apply_priority(&s.roblox_priority);
}

/// Called every few seconds while Roblox runs: new Roblox windows get the priority, and the
/// memory is trimmed on its interval.
pub fn tick(app: &AppHandle, last_trim: &mut Instant) {
    let s = app.state::<SettingsStore>().get();
    apply_priority(&s.roblox_priority);
    if s.trim_memory_min > 0 && last_trim.elapsed() >= Duration::from_secs(s.trim_memory_min as u64 * 60) {
        *last_trim = Instant::now();
        trim();
    }
}

/// Roblox closed: programs marked "close with Roblox" go too.
pub fn roblox_stopped() {
    let list = started().lock().map(|mut l| std::mem::take(&mut *l)).unwrap_or_default();
    for (pid, close) in list {
        if close {
            crate::procs::end(pid);
        }
    }
}

fn run(c: &Companion) -> Option<u32> {
    let path = std::path::Path::new(&c.path);
    let mut cmd = std::process::Command::new(path);
    if let Some(dir) = path.parent() {
        cmd.current_dir(dir);
    }
    if !c.args.trim().is_empty() {
        cmd.args(c.args.split_whitespace());
    }
    cmd.spawn().ok().map(|ch| ch.id())
}

#[cfg(windows)]
fn apply_priority(level: &str) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        GetPriorityClass, OpenProcess, SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS, HIGH_PRIORITY_CLASS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION,
    };
    let class = match level {
        "above" => ABOVE_NORMAL_PRIORITY_CLASS,
        "high" => HIGH_PRIORITY_CLASS,
        _ => return,
    };
    for pid in crate::procs::roblox_pids() {
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { continue };
            if GetPriorityClass(h) != class.0 {
                let _ = SetPriorityClass(h, class);
            }
            let _ = CloseHandle(h);
        }
    }
}

#[cfg(windows)]
fn trim() {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, SetProcessWorkingSetSize, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA};
    for pid in crate::procs::roblox_pids() {
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { continue };
            // (-1, -1): Windows moves the process's pages out of RAM; they come back as needed
            let _ = SetProcessWorkingSetSize(h, usize::MAX, usize::MAX);
            let _ = CloseHandle(h);
        }
    }
}

#[cfg(not(windows))]
fn apply_priority(_level: &str) {}
#[cfg(not(windows))]
fn trim() {}
