//! The in-game overlay: a small click-through panel over a corner of the Roblox window with the
//! game's FPS, the ping to the server and the server's own state. Nothing touches Roblox:
//! - FPS: Windows' own event tracing counts the frames the game shows (DXGI "present" events),
//!   the way PresentMon does. Windows allows that only with administrator rights, so a small
//!   helper (AniBlox itself with `--fps-helper`) runs from a Task Scheduler task that is set up
//!   once with one administrator prompt; the helper writes the number to fps.json.
//! - ping: an ICMP echo to the server address Roblox's log names (close to, not the same as,
//!   Roblox's own ping, which goes over its UDP protocol);
//! - the server: FPS and the players' average ping from Roblox's public server list.

use crate::settings::SettingsStore;
use crate::util::{data_dir, Res};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "overlay";
const W: f64 = 230.0;
const H: f64 = 120.0;

fn task_name() -> &'static str {
    if crate::util::TEST { "AniBlox Test FPS" } else { "AniBlox FPS" }
}

fn fps_file() -> std::path::PathBuf {
    data_dir().join("fps.json")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct FpsNow {
    fps: u32,
    /// unix ms of the reading
    at: u64,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct OverlayData {
    fps: Option<u32>,
    ping: Option<u32>,
    server_fps: Option<f64>,
    server_ping: Option<u32>,
    show_fps: bool,
    show_ping: bool,
    show_server: bool,
    corner: String,
    /// the FPS helper isn't set up (the panel says where to turn it on)
    fps_missing: bool,
}

// ---------- the FPS helper (runs elevated, from the scheduled task) ----------

/// `AniBlox.exe --fps-helper`: counts the Roblox window's presented frames each second until
/// Roblox closes. Returns true when this start was the helper (nothing else should run).
pub fn fps_helper_intercept() -> bool {
    if !std::env::args().any(|a| a == "--fps-helper") {
        return false;
    }
    #[cfg(windows)]
    fps_helper();
    true
}

#[cfg(windows)]
fn fps_helper() {
    use ferrisetw::provider::Provider;
    use ferrisetw::trace::{stop_trace_by_name, UserTrace};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Arc;

    // another helper already counting: nothing to do
    if crate::util::read_json::<FpsNow>(&fps_file()).is_some_and(|f| now_ms().saturating_sub(f.at) < 3000) {
        return;
    }
    // Roblox may still be starting
    let started = Instant::now();
    let pid = loop {
        if let Some(p) = crate::procs::roblox_pids().first().copied() {
            break p;
        }
        if started.elapsed() > Duration::from_secs(120) {
            return;
        }
        std::thread::sleep(Duration::from_secs(1));
    };
    let name = task_name().replace(' ', "");
    // a session left behind by a helper that was killed
    let _ = stop_trace_by_name(&name);
    let frames = Arc::new(AtomicU32::new(0));
    let f2 = frames.clone();
    // Microsoft-Windows-DXGI; event 42 = Present_Start
    let provider = Provider::by_guid("CA11C036-0102-4A2D-A6AD-F03CFED5D3C9")
        .add_callback(move |record: &ferrisetw::EventRecord, _: &ferrisetw::schema_locator::SchemaLocator| {
            if record.event_id() == 42 && record.process_id() == pid {
                f2.fetch_add(1, Ordering::Relaxed);
            }
        })
        .build();
    let Ok(trace) = UserTrace::new().named(name).enable(provider).start_and_process() else { return };
    let mut last = Instant::now();
    while crate::procs::roblox_pids().contains(&pid) {
        std::thread::sleep(Duration::from_millis(500));
        let secs = last.elapsed().as_secs_f64();
        if secs >= 1.0 {
            let n = frames.swap(0, Ordering::Relaxed) as f64;
            last = Instant::now();
            let _ = crate::util::write_json(&fps_file(), &FpsNow { fps: (n / secs).round() as u32, at: now_ms() });
        }
    }
    let _ = trace.stop();
    let _ = std::fs::remove_file(fps_file());
}

// ---------- setting the helper up (one administrator prompt) ----------

#[cfg(windows)]
fn schtasks(args: &[&str]) -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("schtasks").args(args).creation_flags(0x0800_0000).status().map(|s| s.success()).unwrap_or(false)
}

/// Runs schtasks with administrator rights (Windows asks once) and waits for it.
#[cfg(windows)]
fn schtasks_elevated(args: &str) -> Res<bool> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    let params = HSTRING::from(args);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("runas"),
        lpFile: w!("schtasks.exe"),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    unsafe {
        if ShellExecuteExW(&mut info).is_err() {
            return Err("Права администратора не выданы".into());
        }
        if info.hProcess.is_invalid() {
            return Ok(false);
        }
        WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 1u32;
        let _ = GetExitCodeProcess(info.hProcess, &mut code);
        let _ = CloseHandle(info.hProcess);
        Ok(code == 0)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FpsHelper {
    pub ready: bool,
}

#[tauri::command]
pub async fn overlay_fps_status() -> FpsHelper {
    #[cfg(windows)]
    let ready = tokio::task::spawn_blocking(|| schtasks(&["/Query", "/TN", task_name()])).await.unwrap_or(false);
    #[cfg(not(windows))]
    let ready = false;
    FpsHelper { ready }
}

/// Creates the task: AniBlox with `--fps-helper`, run with the highest rights, started by AniBlox
/// when a game is on (a task's owner may start it without a prompt).
#[tauri::command]
pub async fn overlay_fps_setup() -> Res<FpsHelper> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let args = format!("/Create /TN \"{}\" /TR \"\\\"{}\\\" --fps-helper\" /SC ONCE /ST 00:00 /RL HIGHEST /F", task_name(), exe.display());
        let ok = tokio::task::spawn_blocking(move || schtasks_elevated(&args)).await.map_err(|e| e.to_string())??;
        if !ok {
            return Err("Задание для счётчика FPS не создано".into());
        }
    }
    Ok(overlay_fps_status().await)
}

#[tauri::command]
pub async fn overlay_fps_remove() -> Res<FpsHelper> {
    #[cfg(windows)]
    {
        let args = format!("/Delete /TN \"{}\" /F", task_name());
        tokio::task::spawn_blocking(move || schtasks_elevated(&args)).await.map_err(|e| e.to_string())??;
    }
    Ok(overlay_fps_status().await)
}

// ---------- the panel ----------

/// The Roblox window when it's in front: its client area in screen pixels.
#[cfg(windows)]
fn roblox_area() -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetForegroundWindow, GetWindowThreadProcessId, IsIconic};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() || IsIconic(hwnd).as_bool() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if !crate::procs::roblox_pids().contains(&pid) {
            return None;
        }
        let mut r = RECT::default();
        GetClientRect(hwnd, &mut r).ok()?;
        let mut p = POINT { x: 0, y: 0 };
        let _ = ClientToScreen(hwnd, &mut p);
        Some((p.x, p.y, r.right - r.left, r.bottom - r.top))
    }
}

#[cfg(not(windows))]
fn roblox_area() -> Option<(i32, i32, i32, i32)> {
    None
}

/// Makes the panel ignore the mouse and never take focus from the game.
#[cfg(windows)]
fn no_focus(w: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT};
    let _ = w.set_ignore_cursor_events(true);
    if let Ok(h) = w.hwnd() {
        let hwnd = windows::Win32::Foundation::HWND(h.0);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE.0 | WS_EX_TRANSPARENT.0 | WS_EX_TOOLWINDOW.0) as isize);
        }
    }
}

fn place(w: &tauri::WebviewWindow, area: (i32, i32, i32, i32), corner: &str) {
    // the panel grows on a big screen like the launcher does
    let scale = w.scale_factor().unwrap_or(1.0) * crate::ui::grow(w.app_handle());
    let (pw, ph) = ((W * scale) as i32, (H * scale) as i32);
    let m = (12.0 * scale) as i32;
    let (x, y, aw, ah) = area;
    let px = if corner.ends_with('l') { x + m } else { x + aw - pw - m };
    let py = if corner.starts_with('b') { y + ah - ph - m } else { y + m };
    let _ = w.set_position(tauri::PhysicalPosition::new(px, py));
}

/// The server's FPS and average ping from Roblox's public list (up to 5 pages searched).
async fn server_state(place: u64, job: &str) -> Option<(f64, u32)> {
    let mut cursor = String::new();
    for _ in 0..5 {
        let url = format!("https://games.roblox.com/v1/games/{place}/servers/Public?limit=100{}", if cursor.is_empty() { String::new() } else { format!("&cursor={cursor}") });
        let v = crate::auth::get_json(&url).await.ok()?;
        if let Some(s) = v["data"].as_array()?.iter().find(|s| s["id"].as_str() == Some(job)) {
            return Some((s["fps"].as_f64().unwrap_or(0.0), s["ping"].as_u64().unwrap_or(0) as u32));
        }
        cursor = v["nextPageCursor"].as_str()?.to_string();
    }
    None
}

/// Watches the game once a second: shows the panel over Roblox while a game is in front, feeds it.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut data = OverlayData::default();
        let mut last_ping = Instant::now() - Duration::from_secs(60);
        let mut last_server = Instant::now() - Duration::from_secs(600);
        let mut last_run = Instant::now() - Duration::from_secs(600);
        let mut helper_ready: Option<bool> = None;
        let mut job = String::new();
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let s = app.state::<SettingsStore>().get().overlay;
            let session = app.state::<crate::activity::ActivityHub>().session();
            let area = if s.on && session.status == "playing" { roblox_area() } else { None };
            let Some(area) = area else {
                if let Some(w) = app.get_webview_window(LABEL) {
                    if !s.on {
                        let _ = w.close();
                    } else {
                        let _ = w.hide();
                    }
                }
                continue;
            };
            if session.job_id != job {
                job = session.job_id.clone();
                data = OverlayData::default();
                last_server = Instant::now() - Duration::from_secs(600);
            }
            data.show_fps = s.fps;
            data.show_ping = s.ping;
            data.show_server = s.server;
            data.corner = s.corner.clone();

            if s.ping && !session.server_ip.is_empty() && last_ping.elapsed() > Duration::from_secs(2) {
                last_ping = Instant::now();
                let ip = session.server_ip.clone();
                data.ping = tokio::task::spawn_blocking(move || crate::servers::icmp_ping(&ip)).await.ok().flatten();
            }
            if s.server && session.place_id > 0 && !job.is_empty() && last_server.elapsed() > Duration::from_secs(60) {
                last_server = Instant::now();
                if let Some((f, p)) = server_state(session.place_id, &job).await {
                    data.server_fps = Some(f);
                    data.server_ping = Some(p);
                }
            }
            if s.fps {
                let reading = crate::util::read_json::<FpsNow>(&fps_file()).filter(|f| now_ms().saturating_sub(f.at) < 2500);
                data.fps = reading.map(|f| f.fps);
                if helper_ready.is_none() {
                    helper_ready = Some(overlay_fps_status().await.ready);
                }
                data.fps_missing = helper_ready == Some(false);
                // the helper isn't counting yet: start it (at most every 15 s)
                #[cfg(windows)]
                if data.fps.is_none() && helper_ready == Some(true) && last_run.elapsed() > Duration::from_secs(15) {
                    last_run = Instant::now();
                    let name = task_name();
                    let _ = tokio::task::spawn_blocking(move || schtasks(&["/Run", "/TN", name])).await;
                }
            }

            let w = match app.get_webview_window(LABEL) {
                Some(w) => w,
                None => {
                    let built = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html#overlay".into()))
                        .title("AniBlox overlay")
                        .inner_size(W * crate::ui::grow(&app), H * crate::ui::grow(&app))
                        .decorations(false)
                        .transparent(true)
                        .background_color(tauri::window::Color(0, 0, 0, 0))
                        .shadow(false)
                        .resizable(false)
                        .always_on_top(true)
                        .skip_taskbar(true)
                        .focused(false)
                        .visible(false)
                        .build();
                    match built {
                        Ok(w) => {
                            let _ = w.set_zoom(crate::ui::grow(&app));
                            #[cfg(windows)]
                            no_focus(&w);
                            w
                        }
                        Err(e) => {
                            crate::util::log(format!("overlay window: {e}"));
                            continue;
                        }
                    }
                }
            };
            place(&w, area, &s.corner);
            if !w.is_visible().unwrap_or(false) {
                let _ = w.show();
            }
            let _ = app.emit_to(LABEL, "overlay:data", data.clone());
        }
    });
}
