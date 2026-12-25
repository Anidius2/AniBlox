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
const W: f64 = 160.0;
const H: f64 = 70.0;
/// room around the panel inside its window (CSS pixels), for the outline of its text
/// Room around the panel inside its window: the number's colour pop (×1.28) and the outline fit in it.
const PAD: f64 = 14.0;

/// The panel's own size as the page measured it (turned and scaled), in CSS pixels.
static BOX: std::sync::Mutex<(f64, f64)> = std::sync::Mutex::new((W, H));
/// While the panel is being moved in the game: the Roblox window's area it covers.
static EDIT: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);
/// The place the panel was moved to, saved when moving ends: centre x, y (0…1), size, turn.
static PENDING: std::sync::Mutex<Option<(f64, f64, f64, f64)>> = std::sync::Mutex::new(None);
/// The Roblox window last seen in front (for moving the panel from the launcher).
static LAST_AREA: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);

fn task_name() -> &'static str {
    if crate::util::TEST { "AniBlox Test FPS" } else { "AniBlox FPS" }
}

/// Set when the FPS helper is set up or removed: the panel checks it again right away.
static HELPER_CHANGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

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
    /// the server doesn't answer pings: the ping is worked out from the distance
    ping_rough: bool,
    server_fps: Option<f64>,
    server_ping: Option<u32>,
    show_fps: bool,
    show_ping: bool,
    show_server: bool,
    corner: String,
    scale: f64,
    rot: f64,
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
    HELPER_CHANGED.store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(overlay_fps_status().await)
}

#[tauri::command]
pub async fn overlay_fps_remove() -> Res<FpsHelper> {
    #[cfg(windows)]
    {
        let args = format!("/Delete /TN \"{}\" /F", task_name());
        tokio::task::spawn_blocking(move || schtasks_elevated(&args)).await.map_err(|e| e.to_string())??;
    }
    HELPER_CHANGED.store(true, std::sync::atomic::Ordering::Relaxed);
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

/// Normally the panel ignores the mouse and never takes focus from the game; while it is being
/// moved it takes both.
fn clickthrough(w: &tauri::WebviewWindow, on: bool) {
    let _ = w.set_ignore_cursor_events(on);
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT};
        let hwnd = windows::Win32::Foundation::HWND(h.0);
        let quiet = (WS_EX_NOACTIVATE.0 | WS_EX_TRANSPARENT.0) as isize;
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) | WS_EX_TOOLWINDOW.0 as isize;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, if on { ex | quiet } else { ex & !quiet });
        }
    }
}

fn set_rect(w: &tauri::WebviewWindow, x: i32, y: i32, pw: i32, ph: i32) {
    if w.inner_size().ok().map(|s| (s.width as i32, s.height as i32)) != Some((pw, ph)) {
        let _ = w.set_size(tauri::PhysicalSize::new(pw.max(1) as u32, ph.max(1) as u32));
    }
    if w.outer_position().ok().map(|p| (p.x, p.y)) != Some((x, y)) {
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// The panel's window: as big as the panel, where the player put it (or in a corner).
fn place(w: &tauri::WebviewWindow, area: (i32, i32, i32, i32), s: &crate::settings::OverlaySettings) {
    // the panel grows on a big screen like the launcher does
    let k = w.scale_factor().unwrap_or(1.0) * crate::ui::grow(w.app_handle());
    let (bw, bh) = *BOX.lock().unwrap_or_else(|e| e.into_inner());
    let (pw, ph) = (((bw + PAD * 2.0) * k).ceil() as i32, ((bh + PAD * 2.0) * k).ceil() as i32);
    let (x, y, aw, ah) = area;
    // the empty room around the panel may stick out of the game window, the panel itself doesn't
    let pad = (PAD * k) as i32;
    let fit = |v: i32, lo: i32, len: i32, size: i32| v.min(lo + len - size + pad).max(lo - pad);
    let (px, py) = if s.x >= 0.0 && s.y >= 0.0 {
        let cx = x + (s.x * aw as f64) as i32;
        let cy = y + (s.y * ah as f64) as i32;
        (fit(cx - pw / 2, x, aw, pw), fit(cy - ph / 2, y, ah, ph))
    } else {
        // 12 px from the edges to the panel itself
        let m = ((12.0 - PAD) * k) as i32;
        let px = if s.corner.ends_with('l') { x + m } else { x + aw - pw - m };
        let py = if s.corner.starts_with('b') { y + ah - ph - m } else { y + m };
        (px, py)
    };
    set_rect(w, px, py, pw, ph);
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EditState {
    on: bool,
    x: f64,
    y: f64,
    scale: f64,
    rot: f64,
}

/// The panel's window, made the first time it's needed (hidden, click-through).
fn ensure_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return Some(w);
    }
    let g = crate::ui::grow(app);
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#overlay".into()))
        .title("AniBlox overlay")
        .inner_size(W * g, H * g)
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
            let _ = w.set_zoom(g);
            clickthrough(&w, true);
            Some(w)
        }
        Err(e) => {
            crate::util::log(format!("overlay window: {e}"));
            None
        }
    }
}

/// The screen the launcher is on (or the main one), whole: where the panel is set up when no game is open.
fn screen_area(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    let m = app.get_webview_window("main").and_then(|w| w.current_monitor().ok().flatten()).or_else(|| app.primary_monitor().ok().flatten())?;
    let (p, z) = (m.position(), m.size());
    Some((p.x, p.y, z.width as i32, z.height as i32))
}

/// The setup in progress, for a panel window that is still loading when it starts.
static EDIT_STATE: std::sync::Mutex<Option<EditState>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn overlay_edit_state() -> Option<EditState> {
    EDIT_STATE.lock().ok().and_then(|e| e.clone())
}

/// The hotkey (Alt+O) or the launcher's button: starts moving the panel in the game, or ends it.
pub fn toggle_edit(app: &AppHandle) {
    if EDIT.lock().map(|e| e.is_some()).unwrap_or(false) {
        finish_edit(app);
    } else {
        start_edit(app);
    }
}

fn start_edit(app: &AppHandle) {
    let ru = app.state::<SettingsStore>().get().is_ru();
    let s = app.state::<SettingsStore>().get().overlay;
    if !s.on {
        crate::notify::info(app, if ru { "Оверлей выключен: Настройки → Оверлей" } else { "The overlay is off: Settings → Overlay" }.to_string());
        return;
    }
    // over the game when one is open, otherwise right over the screen
    let game = if crate::procs::roblox_running() { roblox_area().or_else(|| *LAST_AREA.lock().unwrap_or_else(|e| e.into_inner())) } else { None };
    let (Some(area), Some(w)) = (game.or_else(|| screen_area(app)), ensure_window(app)) else {
        let _ = ru;
        return;
    };
    // where the panel stands now, as a share of that area
    let (x, y, aw, ah) = area;
    let (cx, cy) = if s.x >= 0.0 && s.y >= 0.0 {
        (s.x, s.y)
    } else {
        let k = w.scale_factor().unwrap_or(1.0) * crate::ui::grow(app);
        let (bw, bh) = *BOX.lock().unwrap_or_else(|e| e.into_inner());
        let (hx, hy) = ((12.0 + bw / 2.0) * k / aw.max(1) as f64, (12.0 + bh / 2.0) * k / ah.max(1) as f64);
        (if s.corner.ends_with('l') { hx } else { 1.0 - hx }, if s.corner.starts_with('b') { 1.0 - hy } else { hy })
    };
    if let Ok(mut e) = EDIT.lock() {
        *e = Some(area);
    }
    if let Ok(mut p) = PENDING.lock() {
        *p = None;
    }
    set_rect(&w, x, y, aw, ah);
    clickthrough(&w, false);
    let _ = w.show();
    let _ = w.set_focus();
    let st = EditState { on: true, x: cx.clamp(0.0, 1.0), y: cy.clamp(0.0, 1.0), scale: s.scale, rot: s.rot };
    if let Ok(mut e) = EDIT_STATE.lock() {
        *e = Some(st.clone());
    }
    let _ = app.emit_to(LABEL, "overlay:edit", st);
}

fn finish_edit(app: &AppHandle) {
    if EDIT.lock().map(|e| e.is_none()).unwrap_or(true) {
        return;
    }
    // the dark layer and the frame fold away first (always called off the main thread)
    let _ = app.emit_to(LABEL, "overlay:leave", ());
    std::thread::sleep(Duration::from_millis(220));
    let was = EDIT.lock().map(|mut e| e.take()).unwrap_or(None);
    if was.is_none() {
        return;
    }
    if let Ok(mut e) = EDIT_STATE.lock() {
        *e = None;
    }
    let moved = PENDING.lock().map(|mut p| p.take()).unwrap_or(None);
    let store = app.state::<SettingsStore>();
    let mut s = store.get().overlay;
    if let Some((x, y, scale, rot)) = moved {
        s.x = x.clamp(0.0, 1.0);
        s.y = y.clamp(0.0, 1.0);
        s.scale = scale.clamp(0.5, 3.0);
        s.rot = rot;
        if let Ok(v) = serde_json::to_value(&s) {
            let _ = store.patch(serde_json::json!({ "overlay": v }));
        }
        // the launcher's settings page shows the new place (and doesn't write the old one back)
        let _ = app.emit("settings:reload", ());
    }
    let _ = app.emit_to(LABEL, "overlay:edit", EditState { on: false, x: s.x, y: s.y, scale: s.scale, rot: s.rot });
    if let Some(w) = app.get_webview_window(LABEL) {
        clickthrough(&w, true);
        // straight back to the panel's own size, not a moment later
        if !crate::procs::roblox_running() {
            let _ = w.hide();
        } else if let Some(area) = was {
            place(&w, area, &s);
        }
    }
    // the game (or the launcher, when it was set up without one) gets the keyboard back
    match crate::procs::roblox_pids().into_iter().next() {
        Some(pid) => crate::procs::bring_to_front(pid),
        None => crate::ui::focus(app, "main"),
    }
}

/// The page measured the panel (after a turn or a new size): its window follows.
#[tauri::command]
pub fn overlay_box(app: AppHandle, w: f64, h: f64) {
    if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) {
        return;
    }
    let new = (w.min(2000.0), h.min(2000.0));
    let changed = BOX.lock().map(|mut b| std::mem::replace(&mut *b, new) != new).unwrap_or(false);
    // a new size (after moving it, or another row shown): the window follows at once, not a second later
    if changed && EDIT.lock().map(|e| e.is_none()).unwrap_or(false) {
        if let (Some(win), Some(area)) = (app.get_webview_window(LABEL), *LAST_AREA.lock().unwrap_or_else(|e| e.into_inner())) {
            if win.is_visible().unwrap_or(false) {
                place(&win, area, &app.state::<SettingsStore>().get().overlay);
            }
        }
    }
}

/// The panel was dragged, resized or turned in the game (kept when moving ends).
#[tauri::command]
pub fn overlay_edit_move(x: f64, y: f64, scale: f64, rot: f64) {
    if [x, y, scale, rot].iter().all(|v| v.is_finite()) {
        if let Ok(mut p) = PENDING.lock() {
            *p = Some((x, y, scale, rot));
        }
    }
}

/// "Done" / Esc in the game, or the launcher's "Set up in the game" button.
#[tauri::command]
pub async fn overlay_edit(app: AppHandle, on: bool) {
    let editing = EDIT.lock().map(|e| e.is_some()).unwrap_or(false);
    if on != editing {
        let _ = tauri::async_runtime::spawn_blocking(move || toggle_edit(&app)).await;
    }
}

/// "Cancel": the panel goes back where it was, nothing is saved.
#[tauri::command]
pub async fn overlay_edit_cancel(app: AppHandle) {
    if EDIT.lock().map(|e| e.is_some()).unwrap_or(false) {
        if let Ok(mut p) = PENDING.lock() {
            *p = None;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || finish_edit(&app)).await;
    }
}

/// The server's FPS and average ping from Roblox's public list (up to 10 pages searched:
/// a big game has thousands of servers, and a server further down isn't found).
async fn server_state(place: u64, job: &str) -> Option<(f64, u32)> {
    let mut cursor = String::new();
    for _ in 0..10 {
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
        let (mut ping_ip, mut ping_misses, mut last_ping_try) = (String::new(), 0u32, Instant::now());
        let mut last_server = Instant::now() - Duration::from_secs(600);
        let mut ping_job: Option<tokio::task::JoinHandle<(String, Option<(u32, bool)>)>> = None;
        let mut server_job: Option<tokio::task::JoinHandle<(String, Option<(f64, u32)>)>> = None;
        // the server wasn't in the public list this many times: not searched again on this server
        let mut server_misses = 0u32;
        let mut last_run = Instant::now() - Duration::from_secs(600);
        let mut helper_ready: Option<bool> = None;
        let mut last_check = Instant::now();
        let mut job = String::new();
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let s = app.state::<SettingsStore>().get().overlay;
            let session = app.state::<crate::activity::ActivityHub>().session();
            let editing = *EDIT.lock().unwrap_or_else(|e| e.into_inner());
            if editing.is_some() && !s.on {
                let a = app.clone();
                let _ = tokio::task::spawn_blocking(move || finish_edit(&a)).await;
                continue;
            }
            let area = match editing {
                Some(a) => Some(a),
                None if s.on && session.status == "playing" => roblox_area(),
                None => None,
            };
            if editing.is_none() && area.is_some() {
                if let Ok(mut l) = LAST_AREA.lock() {
                    *l = area;
                }
            }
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
                server_misses = 0;
            }
            data.show_fps = s.fps;
            data.show_ping = s.ping;
            data.show_server = s.server;
            data.corner = s.corner.clone();
            data.scale = s.scale;
            data.rot = s.rot;

            // the ping and the server's state are measured off the loop: a slow answer (up to
            // 1.5 s for a ping, several pages of Roblox's list) doesn't freeze the panel
            if let Some(j) = ping_job.take_if(|j| j.is_finished()) {
                if let Ok((ip, got)) = j.await {
                    if ip == ping_ip {
                        match got {
                            Some((ms, rough)) => {
                                if !rough {
                                    ping_misses = 0;
                                }
                                data.ping = Some(ms.max(1));
                                data.ping_rough = rough;
                            }
                            None => ping_misses += 1,
                        }
                    }
                }
            }
            if s.ping && !session.server_ip.is_empty() && ping_job.is_none() && last_ping.elapsed() > Duration::from_secs(2) {
                last_ping = Instant::now();
                let ip = session.server_ip.clone();
                if ip != ping_ip {
                    // a new server: start over
                    ping_ip = ip.clone();
                    ping_misses = 0;
                    data.ping = None;
                    data.ping_rough = false;
                }
                if ping_misses < 5 || last_ping_try.elapsed() > Duration::from_secs(30) {
                    last_ping_try = Instant::now();
                    // after 3 silent tries: by distance instead (asked once per server)
                    let rough = ping_misses >= 3 && !data.ping_rough;
                    ping_job = Some(tokio::spawn(async move {
                        let ip2 = ip.clone();
                        let got = tokio::task::spawn_blocking(move || crate::servers::icmp_ping(&ip2)).await.ok().flatten().map(|ms| (ms, false));
                        let got = match got {
                            None if rough => crate::servers::rough_ping(&ip).await.map(|ms| (ms, true)),
                            g => g,
                        };
                        (ip, got)
                    }));
                }
            }
            if let Some(j) = server_job.take_if(|j| j.is_finished()) {
                if let Ok((for_job, got)) = j.await {
                    if for_job == job {
                        if let Some((f, p)) = got {
                            server_misses = 0;
                            data.server_fps = Some(f);
                            data.server_ping = Some(p);
                        } else {
                            server_misses += 1;
                        }
                    }
                }
            }
            if s.server && session.place_id > 0 && !job.is_empty() && server_job.is_none() && server_misses < 3 && last_server.elapsed() > Duration::from_secs(60) {
                last_server = Instant::now();
                let (place, j) = (session.place_id, job.clone());
                server_job = Some(tokio::spawn(async move {
                    let got = server_state(place, &j).await;
                    (j, got)
                }));
            }
            if s.fps {
                let reading = crate::util::read_json::<FpsNow>(&fps_file()).filter(|f| now_ms().saturating_sub(f.at) < 2500);
                data.fps = reading.map(|f| f.fps);
                // checked once, then again after a setup or removal, and every 20 s while it's missing
                // (it may have been set up from another AniBlox window or by hand)
                let changed = HELPER_CHANGED.swap(false, std::sync::atomic::Ordering::Relaxed);
                if helper_ready.is_none() || changed || (helper_ready == Some(false) && last_check.elapsed() > Duration::from_secs(20)) {
                    last_check = Instant::now();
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

            let Some(w) = ensure_window(&app) else { continue };
            if editing.is_none() {
                place(&w, area, &s);
            }
            if !w.is_visible().unwrap_or(false) {
                let _ = w.show();
            }
            let _ = app.emit_to(LABEL, "overlay:data", data.clone());
        }
    });
}
