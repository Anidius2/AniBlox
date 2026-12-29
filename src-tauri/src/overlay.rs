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
/// The panel's own size, a rough default (the page lays it out itself now).
static BOX: std::sync::Mutex<(f64, f64)> = std::sync::Mutex::new((W, H));
/// While the panel is being moved in the game: the Roblox window's area it covers.
static EDIT: std::sync::Mutex<Option<(i32, i32, i32, i32)>> = std::sync::Mutex::new(None);
/// The place the panel was moved to, saved when moving ends: centre x, y (0…1), size, turn.
static PENDING: std::sync::Mutex<Option<(f64, f64, f64, f64)>> = std::sync::Mutex::new(None);
/// The pop-ups' place and size, moved while setting up (x, y, scale).
static NOTE_PENDING: std::sync::Mutex<Option<(f64, f64, f64)>> = std::sync::Mutex::new(None);
/// The panels as the editor last had them (None = not changed this edit).
static LAYOUT_PENDING: std::sync::Mutex<Option<EditLayout>> = std::sync::Mutex::new(None);

/// Everything about the panels the editor changes: all panels with their rows (the main one has the
/// id "main"), and rows turned off from a panel's menu.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct EditLayout {
    groups: Vec<crate::settings::OverlayGroup>,
    hide: Vec<String>,
}

/// A panel apart from the main one, as the overlay draws it: only rows that are on, its own look.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct GroupData {
    id: String,
    rows: Vec<String>,
    x: f64,
    y: f64,
    scale: f64,
    rot: f64,
    style: String,
}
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

/// The game's FPS right now from the FPS helper (None: not set up, or no fresh reading).
pub fn fps_now() -> Option<u32> {
    crate::util::read_json::<FpsNow>(&fps_file()).filter(|f| now_ms().saturating_sub(f.at) < 2500).map(|f| f.fps)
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
    /// players on the server and its size
    players: Option<u32>,
    max_players: Option<u32>,
    /// the server's city and country
    region: String,
    /// unix seconds the game started (the page counts the time itself)
    since: u64,
    /// processor and graphics card load, percent
    cpu: Option<u32>,
    gpu: Option<u32>,
    /// the graphics card's temperature, °C
    temp: Option<u32>,
    /// the rows turned on, in order, and the panel's look
    rows: Vec<String>,
    style: String,
    /// the panel's centre, 0…1 of the game window (below 0: it stands in `corner`)
    x: f64,
    y: f64,
    /// the other panels (each with its own place, size, turn and look)
    groups: Vec<GroupData>,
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

/// The game's window, last seen in front (kept so the setup can follow it while the setup itself
/// has the focus, e.g. when the game goes fullscreen or back with F11).
static GAME_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// The Roblox window when it's in front: its client area in screen pixels.
#[cfg(windows)]
fn roblox_area() -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if !crate::procs::roblox_pids().contains(&pid) {
            return None;
        }
        GAME_HWND.store(hwnd.0 as isize, std::sync::atomic::Ordering::Relaxed);
        client_area(hwnd)
    }
}

/// The game's window wherever the focus is (the last one seen in front, while it still exists).
#[cfg(windows)]
fn game_window_area() -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::UI::WindowsAndMessaging::IsWindow;
    let h = GAME_HWND.load(std::sync::atomic::Ordering::Relaxed);
    if h == 0 {
        return None;
    }
    let hwnd = windows::Win32::Foundation::HWND(h as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return None;
        }
    }
    client_area(hwnd)
}

#[cfg(windows)]
fn client_area(hwnd: windows::Win32::Foundation::HWND) -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsIconic};
    unsafe {
        if IsIconic(hwnd).as_bool() {
            return None;
        }
        let mut r = RECT::default();
        GetClientRect(hwnd, &mut r).ok()?;
        let mut p = POINT { x: 0, y: 0 };
        let _ = ClientToScreen(hwnd, &mut p);
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        (w > 0 && h > 0).then_some((p.x, p.y, w, h))
    }
}

#[cfg(not(windows))]
fn roblox_area() -> Option<(i32, i32, i32, i32)> {
    None
}

#[cfg(not(windows))]
fn game_window_area() -> Option<(i32, i32, i32, i32)> {
    None
}

/// How much of its screen the game window takes (the smaller side), 0.4–1. Everything on the
/// overlay is sized by it, so a layout made in fullscreen looks the same, only smaller, in a
/// window — and one made in a window the same in fullscreen.
fn area_fit(app: &AppHandle, area: (i32, i32, i32, i32)) -> f64 {
    let (x, y, aw, ah) = area;
    let (cx, cy) = (x + aw / 2, y + ah / 2);
    let mons = app.available_monitors().unwrap_or_default();
    let m = mons
        .iter()
        .find(|m| {
            let (p, z) = (m.position(), m.size());
            cx >= p.x && cy >= p.y && cx < p.x + z.width as i32 && cy < p.y + z.height as i32
        })
        .cloned()
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = m else { return 1.0 };
    let z = m.size();
    let f = (aw as f64 / z.width.max(1) as f64).min(ah as f64 / z.height.max(1) as f64);
    // a window a few pixels short of the screen (a title bar, the taskbar) counts as full
    if f > 0.9 { 1.0 } else { f.clamp(0.4, 1.0) }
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
fn place(w: &tauri::WebviewWindow, area: (i32, i32, i32, i32), _s: &crate::settings::OverlaySettings) {
    // the overlay window covers the whole game window; the page draws the panel and any detached
    // rows at their own fractions inside it, and stays click-through so it never blocks the game
    let (x, y, aw, ah) = area;
    let k = w.scale_factor().unwrap_or(1.0) * crate::ui::grow(w.app_handle()) * area_fit(w.app_handle(), area);
    if ZOOM_NOW.swap((k * 1000.0) as i64, std::sync::atomic::Ordering::Relaxed) != (k * 1000.0) as i64 {
        let _ = w.set_zoom(k);
    }
    set_rect(w, x, y, aw, ah);
}

/// The zoom last given to the panel window (x1000), so it is set only when it changes.
static ZOOM_NOW: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EditState {
    on: bool,
    x: f64,
    y: f64,
    scale: f64,
    rot: f64,
    /// the pop-ups' place, size and look (a sample card is moved along with the panel)
    note_on: bool,
    note_x: f64,
    note_y: f64,
    note_scale: f64,
    note_style: String,
    /// every panel with all its rows (turned off ones too); the main one is "main" and sits at x, y
    groups: Vec<crate::settings::OverlayGroup>,
    /// the common look (a panel with no look of its own uses it) and the rows that are on
    def_style: String,
    on_rows: Vec<String>,
}

/// The editor's starting state for these settings, the main panel's centre given.
fn edit_state(s: &crate::settings::OverlaySettings, on: bool, x: f64, y: f64) -> EditState {
    let (main, others) = s.layout();
    let mut groups = vec![crate::settings::OverlayGroup { id: "main".into(), rows: main, x, y, scale: if s.scale > 0.0 { s.scale } else { 1.0 }, rot: s.rot, style: s.main_style.clone() }];
    groups.extend(others);
    EditState {
        on,
        x,
        y,
        scale: s.scale,
        rot: s.rot,
        note_on: s.notes.on,
        note_x: s.notes.x,
        note_y: s.notes.y,
        note_scale: s.notes.scale,
        note_style: s.notes.style.clone(),
        groups,
        def_style: s.style.clone(),
        on_rows: s.rows(),
    }
}

// ---------- AniBlox's pop-ups over the game ----------

const NOTE_LABEL: &str = "ovnote";

/// A pop-up's size by its look (CSS px, before the size setting and the screen's growth).
fn note_size(style: &str) -> (f64, f64) {
    match style {
        "line" => (440.0, 56.0),
        "text" => (440.0, 88.0),
        _ => (360.0, 96.0),
    }
}

/// Shows a pop-up over the game instead of in the screen corner, when the overlay is on, its
/// pop-ups are on and a game is in front. False: the usual pop-up window shows it.
/// Call off the main thread (it may build a window).
pub fn show_note(app: &AppHandle) -> bool {
    let s = app.state::<SettingsStore>().get().overlay;
    if !s.on || !s.notes.on || app.state::<crate::activity::ActivityHub>().session().status != "playing" {
        return false;
    }
    let Some((ax, ay, aw, ah)) = roblox_area() else { return false };
    if let Some(w) = app.get_webview_window(NOTE_LABEL) {
        let _ = app.emit_to(NOTE_LABEL, "notify:more", ());
        let _ = w;
        return true;
    }
    let g = crate::ui::grow(app);
    let (bw, bh) = note_size(&s.notes.style);
    let k = s.notes.scale.clamp(0.5, 2.0) * g * area_fit(app, (ax, ay, aw, ah));
    let built = WebviewWindowBuilder::new(app, NOTE_LABEL, WebviewUrl::App("index.html#ovnote".into()))
        .title("AniBlox")
        .inner_size(bw * k, bh * k)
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
            let _ = w.set_zoom(k);
            clickthrough(&w, true);
            // its centre at the chosen point of the game window, whole card inside it
            let f = w.scale_factor().unwrap_or(1.0);
            let (pw, ph) = ((bw * k * f) as i32, (bh * k * f) as i32);
            let cx = ax + (s.notes.x.clamp(0.0, 1.0) * aw as f64) as i32;
            let cy = ay + (s.notes.y.clamp(0.0, 1.0) * ah as f64) as i32;
            let px = (cx - pw / 2).min(ax + aw - pw).max(ax);
            let py = (cy - ph / 2).min(ay + ah - ph).max(ay);
            set_rect(&w, px, py, pw, ph);
            let _ = w.show();
            true
        }
        Err(e) => {
            crate::util::log(format!("overlay note window: {e}"));
            false
        }
    }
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
            // a fresh window starts at zoom 1: let the next placing set it
            ZOOM_NOW.store(0, std::sync::atomic::Ordering::Relaxed);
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
    let game = if crate::procs::roblox_running() {
        roblox_area().or_else(game_window_area).or_else(|| *LAST_AREA.lock().unwrap_or_else(|e| e.into_inner()))
    } else {
        None
    };
    let (Some(area), Some(w)) = (game.or_else(|| screen_area(app)), ensure_window(app)) else {
        let _ = ru;
        return;
    };
    // where the panel stands now, as a share of that area
    let (_, _, aw, ah) = area;
    let (cx, cy) = if s.x >= 0.0 && s.y >= 0.0 {
        (s.x, s.y)
    } else {
        let k = w.scale_factor().unwrap_or(1.0) * crate::ui::grow(app) * area_fit(app, area);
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
    if let Ok(mut p) = NOTE_PENDING.lock() {
        *p = None;
    }
    if let Ok(mut p) = LAYOUT_PENDING.lock() {
        *p = None;
    }
    place(&w, area, &s);
    clickthrough(&w, false);
    let _ = w.show();
    let _ = w.set_focus();
    let st = edit_state(&s, true, cx.clamp(0.0, 1.0), cy.clamp(0.0, 1.0));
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
    let note = NOTE_PENDING.lock().map(|mut p| p.take()).unwrap_or(None);
    let layout = LAYOUT_PENDING.lock().map(|mut p| p.take()).unwrap_or(None);
    let store = app.state::<SettingsStore>();
    let mut s = store.get().overlay;
    if moved.is_some() || note.is_some() || layout.is_some() {
        if let Some((x, y, scale, rot)) = moved {
            s.x = x.clamp(0.0, 1.0);
            s.y = y.clamp(0.0, 1.0);
            s.scale = scale.clamp(0.5, 3.0);
            s.rot = rot;
        }
        if let Some((x, y, scale)) = note {
            s.notes.x = x.clamp(0.0, 1.0);
            s.notes.y = y.clamp(0.0, 1.0);
            s.notes.scale = scale.clamp(0.5, 2.0);
        }
        if let Some(l) = layout {
            apply_layout(&mut s, l);
        }
        if let Ok(v) = serde_json::to_value(&s) {
            let _ = store.patch(serde_json::json!({ "overlay": v }));
        }
        // the launcher's settings page shows the new place (and doesn't write the old one back)
        let _ = app.emit("settings:reload", ());
    }
    let _ = app.emit_to(LABEL, "overlay:edit", edit_state(&s, false, s.x, s.y));
    if let Some(w) = app.get_webview_window(LABEL) {
        clickthrough(&w, true);
        // straight back to the panel's own size, not a moment later
        if !crate::procs::roblox_running() {
            let _ = w.hide();
        } else if let Some(area) = was {
            place(&w, area, &s);
        }
    }
    // the game gets the keyboard back; when set up without a game, focus is left where it is
    // (the person may have switched to another window while editing — don't pull the launcher up)
    if let Some(pid) = crate::procs::roblox_pids().into_iter().next() {
        crate::procs::bring_to_front(pid);
    }
}

/// Kept for the page, which still reports the panel's size; the window now covers the whole game
/// window, so there is nothing to resize.
#[tauri::command]
pub fn overlay_box(_app: AppHandle, _w: f64, _h: f64) {
}

/// The panel was dragged, resized or turned in the game (kept when moving ends).
#[tauri::command]
pub fn overlay_edit_move(x: f64, y: f64, scale: f64, rot: f64, what: Option<String>) {
    if what.as_deref() == Some("note") {
        if [x, y, scale].iter().all(|v| v.is_finite()) {
            if let Ok(mut p) = NOTE_PENDING.lock() {
                *p = Some((x, y, scale));
            }
        }
        return;
    }
    if [x, y, scale, rot].iter().all(|v| v.is_finite()) {
        if let Ok(mut p) = PENDING.lock() {
            *p = Some((x, y, scale, rot));
        }
    }
}

/// The panels as the editor has them now (a row moved, pulled out, put into a panel; a panel
/// moved, sized, turned, restyled). Saved on "Done".
#[tauri::command]
pub fn overlay_edit_layout(layout: EditLayout) {
    let ok = layout.groups.iter().all(|g| [g.x, g.y, g.scale, g.rot].iter().all(|v| v.is_finite()));
    if ok && layout.groups.iter().any(|g| g.id == "main") {
        if let Ok(mut p) = LAYOUT_PENDING.lock() {
            *p = Some(layout);
        }
    }
}

/// Writes the editor's panels into the settings: the main one's place and rows, the others,
/// and rows turned off from a panel's menu.
fn apply_layout(s: &mut crate::settings::OverlaySettings, l: EditLayout) {
    let valid = |r: &String| crate::settings::OVERLAY_ROWS.contains(&r.as_str());
    let mut seen: Vec<String> = Vec::new();
    let mut others = Vec::new();
    for g in l.groups {
        let rows: Vec<String> = g.rows.iter().filter(|r| valid(r) && !seen.contains(r)).cloned().collect();
        seen.extend(rows.iter().cloned());
        let style = if crate::settings::OVERLAY_STYLES.contains(&g.style.as_str()) { g.style.clone() } else { String::new() };
        if g.id == "main" {
            s.x = g.x.clamp(0.0, 1.0);
            s.y = g.y.clamp(0.0, 1.0);
            s.scale = g.scale.clamp(0.5, 3.0);
            s.rot = g.rot;
            s.order = rows;
            s.main_style = style;
        } else if !rows.is_empty() {
            others.push(crate::settings::OverlayGroup { id: g.id, rows, x: g.x.clamp(0.0, 1.0), y: g.y.clamp(0.0, 1.0), scale: g.scale.clamp(0.5, 3.0), rot: g.rot, style });
        }
    }
    s.groups = others;
    s.detached.clear();
    for id in l.hide {
        match id.as_str() {
            "fps" => s.fps = false,
            "ping" => s.ping = false,
            "server" => s.server = false,
            "players" => s.players = false,
            "region" => s.region = false,
            "time" => s.time = false,
            "cpu" => s.cpu = false,
            "gpu" => s.gpu = false,
            "temp" => s.temp = false,
            _ => {}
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
        if let Ok(mut p) = NOTE_PENDING.lock() {
            *p = None;
        }
        if let Ok(mut p) = LAYOUT_PENDING.lock() {
            *p = None;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || finish_edit(&app)).await;
    }
}

/// One server in Roblox's public list.
struct ServerState {
    fps: f64,
    ping: u32,
    players: u32,
    max: u32,
}

/// The server's FPS and average ping from Roblox's public list (up to 10 pages searched:
/// a big game has thousands of servers, and a server further down isn't found).
async fn server_state(place: u64, job: &str) -> Option<ServerState> {
    let mut cursor = String::new();
    for _ in 0..10 {
        let url = format!("https://games.roblox.com/v1/games/{place}/servers/Public?limit=100{}", if cursor.is_empty() { String::new() } else { format!("&cursor={cursor}") });
        let v = crate::auth::get_json(&url).await.ok()?;
        if let Some(s) = v["data"].as_array()?.iter().find(|s| s["id"].as_str() == Some(job)) {
            return Some(ServerState {
                fps: s["fps"].as_f64().unwrap_or(0.0),
                ping: s["ping"].as_u64().unwrap_or(0) as u32,
                players: s["playing"].as_u64().unwrap_or(0) as u32,
                max: s["maxPlayers"].as_u64().unwrap_or(0) as u32,
            });
        }
        cursor = v["nextPageCursor"].as_str()?.to_string();
    }
    None
}

/// Watches the game once a second: shows the panel over Roblox while a game is in front, feeds it.
/// Follows the game window closely (fullscreen ↔ window with F11, moving or resizing the window):
/// the panels move with it at once instead of with the next second's data, and the setup follows
/// it too while the setup has the focus.
fn follow(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(120)).await;
            let Some(w) = app.get_webview_window(LABEL) else { continue };
            if !w.is_visible().unwrap_or(false) {
                continue;
            }
            let editing = *EDIT.lock().unwrap_or_else(|e| e.into_inner());
            match editing {
                None => {
                    let Some(now) = roblox_area() else { continue };
                    let was = *LAST_AREA.lock().unwrap_or_else(|e| e.into_inner());
                    if was != Some(now) {
                        if let Ok(mut l) = LAST_AREA.lock() {
                            *l = Some(now);
                        }
                        let s = app.state::<SettingsStore>().get().overlay;
                        place(&w, now, &s);
                    }
                }
                Some(was) => {
                    // only a setup over the game follows it (not one opened over the screen)
                    if !crate::procs::roblox_running() {
                        continue;
                    }
                    let Some(now) = game_window_area() else { continue };
                    if now != was {
                        if let Ok(mut e) = EDIT.lock() {
                            *e = Some(now);
                        }
                        if let Ok(mut l) = LAST_AREA.lock() {
                            *l = Some(now);
                        }
                        let s = app.state::<SettingsStore>().get().overlay;
                        place(&w, now, &s);
                    }
                }
            }
        }
    });
}

pub fn start(app: &AppHandle) {
    follow(app.clone());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut data = OverlayData::default();
        let mut last_ping = Instant::now() - Duration::from_secs(60);
        let (mut ping_ip, mut ping_misses, mut last_ping_try) = (String::new(), 0u32, Instant::now());
        let mut last_server = Instant::now() - Duration::from_secs(600);
        let mut ping_job: Option<tokio::task::JoinHandle<(String, Option<(u32, bool)>)>> = None;
        let mut server_job: Option<tokio::task::JoinHandle<(String, Option<ServerState>)>> = None;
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
                stats::want(false, false, false);
                if let Some(w) = app.get_webview_window(LABEL) {
                    // the panels fold away before the window goes (the game closed, the overlay turned off)
                    if w.is_visible().unwrap_or(false) {
                        let _ = app.emit_to(LABEL, "overlay:bye", ());
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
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
            // the main panel shows its rows that are on; the other panels likewise, each in its own look
            let (main, others) = s.layout();
            let style_of = |own: &str| if own.is_empty() { s.style.clone() } else { own.to_string() };
            data.rows = main.into_iter().filter(|r| s.row_on(r)).collect();
            data.style = style_of(&s.main_style);
            data.x = s.x;
            data.y = s.y;
            data.groups = others
                .into_iter()
                .filter_map(|g| {
                    let rows: Vec<String> = g.rows.into_iter().filter(|r| s.row_on(r)).collect();
                    (!rows.is_empty()).then(|| GroupData { id: g.id, rows, x: g.x, y: g.y, scale: g.scale, rot: g.rot, style: style_of(&g.style) })
                })
                .collect();
            data.region = session.location.clone();
            data.since = session.since;
            stats::want(s.cpu, s.gpu, s.temp);
            let (cpu, gpu, temp) = stats::get();
            data.cpu = if s.cpu { cpu } else { None };
            data.gpu = if s.gpu { gpu } else { None };
            data.temp = if s.temp { temp } else { None };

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
                        if let Some(st) = got {
                            server_misses = 0;
                            data.server_fps = Some(st.fps);
                            data.server_ping = Some(st.ping);
                            data.players = Some(st.players);
                            data.max_players = (st.max > 0).then_some(st.max);
                        } else {
                            server_misses += 1;
                        }
                    }
                }
            }
            if (s.server || s.players) && session.place_id > 0 && !job.is_empty() && server_job.is_none() && server_misses < 3 && last_server.elapsed() > Duration::from_secs(60) {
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

            // a phone shows the numbers (second screen): the panel leaves the game's screen,
            // the numbers keep being measured for the phone; it comes back when the phone stops
            if editing.is_none() && crate::second::watching() {
                if let (Ok(mut l), Ok(v)) = (LATEST.lock(), serde_json::to_value(&data)) {
                    *l = Some((Instant::now(), v));
                }
                if let Some(w) = app.get_webview_window(LABEL) {
                    if w.is_visible().unwrap_or(false) {
                        let _ = app.emit_to(LABEL, "overlay:bye", ());
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        let _ = w.hide();
                    }
                }
                continue;
            }
            let Some(w) = ensure_window(&app) else { continue };
            if editing.is_none() {
                place(&w, area, &s);
            }
            if !w.is_visible().unwrap_or(false) {
                let _ = w.show();
            }
            if let (Ok(mut l), Ok(v)) = (LATEST.lock(), serde_json::to_value(&data)) {
                *l = Some((Instant::now(), v));
            }
            let _ = app.emit_to(LABEL, "overlay:data", data.clone());
        }
    });
}

/// The panel's last numbers (for the second screen), if they're fresh.
static LATEST: std::sync::Mutex<Option<(Instant, serde_json::Value)>> = std::sync::Mutex::new(None);

pub fn latest() -> Option<serde_json::Value> {
    LATEST.lock().ok()?.as_ref().filter(|(at, _)| at.elapsed() < Duration::from_secs(3)).map(|(_, v)| v.clone())
}

/// The processor's and the graphics card's load for the panel. A small thread samples them once a
/// second, only while the panel shows them; Windows gives both without administrator rights
/// (processor: GetSystemTimes; graphics card: the "GPU Engine" counters Task Manager uses).
mod stats {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    static WANT_CPU: AtomicBool = AtomicBool::new(false);
    static WANT_GPU: AtomicBool = AtomicBool::new(false);
    static WANT_TEMP: AtomicBool = AtomicBool::new(false);
    static RUNNING: AtomicBool = AtomicBool::new(false);
    static LAST: Mutex<(Option<u32>, Option<u32>, Option<u32>)> = Mutex::new((None, None, None));

    /// What the panel shows now; starts the sampling when something is wanted.
    pub fn want(cpu: bool, gpu: bool, temp: bool) {
        WANT_CPU.store(cpu, Ordering::Relaxed);
        WANT_GPU.store(gpu, Ordering::Relaxed);
        WANT_TEMP.store(temp, Ordering::Relaxed);
        if (cpu || gpu || temp) && !RUNNING.swap(true, Ordering::SeqCst) {
            std::thread::spawn(run);
        }
    }

    pub fn get() -> (Option<u32>, Option<u32>, Option<u32>) {
        *LAST.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(cpu: Option<u32>, gpu: Option<u32>, temp: Option<u32>) {
        if let Ok(mut l) = LAST.lock() {
            *l = (cpu, gpu, temp);
        }
    }

    #[cfg(windows)]
    fn run() {
        let mut cpu = Cpu::default();
        let mut gpu: Option<Gpu> = None;
        // stops on its own when nothing is wanted for a while (left the game)
        let mut idle = 0;
        while idle < 10 {
            let (wc, wg) = (WANT_CPU.load(Ordering::Relaxed), WANT_GPU.load(Ordering::Relaxed));
            let wt = WANT_TEMP.load(Ordering::Relaxed);
            idle = if wc || wg || wt { 0 } else { idle + 1 };
            let c = if wc { cpu.sample() } else { None };
            if wg && gpu.is_none() {
                gpu = Gpu::open();
            }
            if !wg {
                gpu = None;
            }
            let g = gpu.as_mut().and_then(|g| g.sample());
            let t = if wt { temp::read() } else { None };
            set(c, g, t);
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
        set(None, None, None);
        RUNNING.store(false, Ordering::SeqCst);
        // asked again in the moment it was stopping
        let (wc, wg, wt) = (WANT_CPU.load(Ordering::Relaxed), WANT_GPU.load(Ordering::Relaxed), WANT_TEMP.load(Ordering::Relaxed));
        if wc || wg || wt {
            want(wc, wg, wt);
        }
    }

    #[cfg(not(windows))]
    fn run() {
        RUNNING.store(false, Ordering::SeqCst);
    }

    /// Busy share of all processor time since the last sample.
    #[cfg(windows)]
    #[derive(Default)]
    struct Cpu {
        prev: Option<(u64, u64, u64)>,
    }

    #[cfg(windows)]
    impl Cpu {
        fn sample(&mut self) -> Option<u32> {
            use windows::Win32::Foundation::FILETIME;
            use windows::Win32::System::Threading::GetSystemTimes;
            let (mut i, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
            unsafe { GetSystemTimes(Some(&mut i), Some(&mut k), Some(&mut u)) }.ok()?;
            let t = |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
            let now = (t(i), t(k), t(u));
            let prev = self.prev.replace(now)?;
            let idle = now.0.saturating_sub(prev.0);
            // kernel time includes the idle time
            let all = now.1.saturating_sub(prev.1) + now.2.saturating_sub(prev.2);
            (all > 0).then(|| ((all.saturating_sub(idle)) * 100 / all).min(100) as u32)
        }
    }

    /// The 3D engine's load over all programs, like Task Manager's "GPU" column.
    #[cfg(windows)]
    struct Gpu {
        query: windows::Win32::System::Performance::PDH_HQUERY,
        counter: windows::Win32::System::Performance::PDH_HCOUNTER,
        warm: bool,
    }

    #[cfg(windows)]
    impl Gpu {
        fn open() -> Option<Self> {
            use windows::Win32::System::Performance::*;
            let mut query = PDH_HQUERY::default();
            let mut counter = PDH_HCOUNTER::default();
            unsafe {
                if PdhOpenQueryW(windows::core::PCWSTR::null(), 0, &mut query) != 0 {
                    return None;
                }
                if PdhAddEnglishCounterW(query, windows::core::w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"), 0, &mut counter) != 0 {
                    let _ = PdhCloseQuery(query);
                    return None;
                }
            }
            Some(Self { query, counter, warm: false })
        }

        fn sample(&mut self) -> Option<u32> {
            use windows::Win32::System::Performance::*;
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return None;
                }
                // a rate needs two samples
                if !self.warm {
                    self.warm = true;
                    return None;
                }
                let (mut size, mut count) = (0u32, 0u32);
                let r = PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, None);
                if r != PDH_MORE_DATA || size == 0 {
                    return None;
                }
                // the buffer holds the items and then their names
                let mut buf = vec![0u64; (size as usize).div_ceil(8)];
                let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
                if PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items)) != 0 {
                    return None;
                }
                let list = std::slice::from_raw_parts(items, count as usize);
                let sum: f64 = list.iter().filter(|i| i.FmtValue.CStatus == 0).map(|i| i.FmtValue.Anonymous.doubleValue).sum();
                Some(sum.round().clamp(0.0, 100.0) as u32)
            }
        }
    }

    /// The graphics card's temperature the way Task Manager reads it: the display driver reports it
    /// to Windows (D3DKMT adapter performance data, Windows 10 2004 and later), for NVIDIA, AMD and
    /// Intel cards alike, no administrator rights and no extra programs. The hottest card wins
    /// (a built-in graphics chip next to a real card often reports nothing).
    #[cfg(windows)]
    mod temp {
        use std::ffi::c_void;

        #[repr(C)]
        #[derive(Default, Clone, Copy)]
        struct Luid {
            low: u32,
            high: i32,
        }
        #[repr(C)]
        #[derive(Default, Clone, Copy)]
        struct AdapterInfo {
            h_adapter: u32,
            luid: Luid,
            num_sources: u32,
            precise_present: i32,
        }
        #[repr(C)]
        struct EnumAdapters2 {
            num: u32,
            adapters: *mut AdapterInfo,
        }
        #[repr(C)]
        struct QueryAdapterInfo {
            h_adapter: u32,
            kind: i32,
            data: *mut c_void,
            size: u32,
        }
        #[repr(C)]
        #[derive(Default)]
        struct PerfData {
            physical_index: u32,
            memory_frequency: u64,
            max_memory_frequency: u64,
            max_memory_frequency_oc: u64,
            memory_bandwidth: u64,
            pcie_bandwidth: u64,
            fan_rpm: u32,
            power: u32,
            /// tenths of a degree Celsius
            temperature: u32,
            power_state_override: u8,
        }
        #[repr(C)]
        struct CloseAdapter {
            h_adapter: u32,
        }
        const KMTQAITYPE_ADAPTERPERFDATA: i32 = 62;

        #[link(name = "gdi32")]
        extern "system" {
            fn D3DKMTEnumAdapters2(p: *mut EnumAdapters2) -> i32;
            fn D3DKMTQueryAdapterInfo(p: *mut QueryAdapterInfo) -> i32;
            fn D3DKMTCloseAdapter(p: *mut CloseAdapter) -> i32;
        }

        pub fn read() -> Option<u32> {
            unsafe {
                let mut e = EnumAdapters2 { num: 0, adapters: std::ptr::null_mut() };
                if D3DKMTEnumAdapters2(&mut e) != 0 || e.num == 0 {
                    return None;
                }
                let mut list = vec![AdapterInfo::default(); e.num as usize];
                e.adapters = list.as_mut_ptr();
                if D3DKMTEnumAdapters2(&mut e) != 0 {
                    return None;
                }
                let mut best: Option<u32> = None;
                for a in list.iter().take(e.num as usize) {
                    let mut perf = PerfData::default();
                    let mut q = QueryAdapterInfo { h_adapter: a.h_adapter, kind: KMTQAITYPE_ADAPTERPERFDATA, data: &mut perf as *mut _ as *mut c_void, size: std::mem::size_of::<PerfData>() as u32 };
                    if D3DKMTQueryAdapterInfo(&mut q) == 0 {
                        let c = (perf.temperature + 5) / 10;
                        // 0 = the driver doesn't report it; anything past 150 °C is not a reading
                        if (1..=150).contains(&c) {
                            best = Some(best.map_or(c, |b: u32| b.max(c)));
                        }
                    }
                    let mut cl = CloseAdapter { h_adapter: a.h_adapter };
                    let _ = D3DKMTCloseAdapter(&mut cl);
                }
                best
            }
        }
    }

    #[cfg(windows)]
    impl Drop for Gpu {
        fn drop(&mut self) {
            unsafe {
                let _ = windows::Win32::System::Performance::PdhCloseQuery(self.query);
            }
        }
    }
}
