//! The tray icon and its menu. The menu is AniBlox's own small window (in the launcher's theme,
//! with Windows' acrylic blur behind it) instead of the grey system menu: open AniBlox, quick
//! rejoins, accounts, flag profiles, close Roblox, exit. Its contents follow the game state.

use crate::activity::{self, ActivityHub};
use crate::launch;
use crate::util::{Ctx, Res};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

static RU: AtomicBool = AtomicBool::new(true);

/// The server the quick actions work with: the one being played, or the last one played.
struct Target {
    place: u64,
    /// None for private servers: those can't be rejoined by id
    job: Option<String>,
    name: String,
    icon: String,
    in_game: bool,
    /// unix seconds: when this game started (in game) or ended (the last one)
    at: u64,
}

fn target(app: &AppHandle) -> Option<Target> {
    let s = app.state::<ActivityHub>().session();
    if (s.status == "playing" || s.status == "joining") && s.place_id > 0 {
        let game = s.game.clone();
        return Some(Target {
            place: s.place_id,
            job: (!s.private_server && !s.job_id.is_empty()).then(|| s.job_id.clone()),
            name: game.as_ref().map(|g| g.name.clone()).unwrap_or_default(),
            icon: game.map(|g| g.icon).unwrap_or_default(),
            in_game: true,
            at: s.since,
        });
    }
    let last = activity::history().into_iter().next()?;
    Some(Target {
        place: last.place_id,
        job: (!last.private_server && !last.job_id.is_empty()).then_some(last.job_id),
        name: last.name,
        icon: last.icon,
        in_game: false,
        at: last.end,
    })
}

// ---------- what the menu shows ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GamePart {
    name: String,
    icon: String,
    in_game: bool,
    can_rejoin: bool,
    at: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudioPart {
    /// the project open now, if any
    open: Option<String>,
    last: Option<String>,
    can_start: bool,
    rojo: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AccountPart {
    id: u64,
    name: String,
    display_name: String,
    avatar: String,
    active: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrayState {
    studio: Option<StudioPart>,
    game: Option<GamePart>,
    roblox: bool,
    accounts: Vec<AccountPart>,
    flags: Vec<String>,
    active_flags: String,
}

fn state(app: &AppHandle) -> TrayState {
    let studio = app.state::<crate::settings::SettingsStore>().get().studio_mode().then(|| StudioPart {
        open: crate::studio::session().map(|s| s.name).filter(|n| !n.is_empty()),
        last: crate::studio::last_name().filter(|n| !n.is_empty()),
        can_start: crate::studio::studio_exe().is_some(),
        rojo: crate::studio::studio_rojo_state().running,
    });
    let game = target(app).map(|t| GamePart { name: t.name, icon: t.icon, in_game: t.in_game, can_rejoin: t.job.is_some(), at: t.at });
    let accs = crate::auth::accounts();
    let active = accs.active.as_ref().map(|a| a.id);
    let accounts = accs
        .list
        .into_iter()
        .map(|a| AccountPart { active: Some(a.id) == active, id: a.id, name: a.name, display_name: a.display_name, avatar: a.avatar })
        .collect();
    let f = crate::fflags::load();
    TrayState { studio, game, roblox: crate::procs::roblox_running(), accounts, flags: f.profiles.keys().cloned().collect(), active_flags: f.active }
}

/// The game state changed: an open menu redraws itself.
pub fn refresh(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MENU) {
        if w.is_visible().unwrap_or(false) {
            let _ = app.emit_to(MENU, "tray:state", state(app));
        }
    }
}

// ---------- the menu window ----------

const MENU: &str = "tray";
/// logical width of the menu; its height follows the contents
const WIDTH: f64 = 312.0;
/// the page has loaded and listens for "tray:open"
static READY: AtomicBool = AtomicBool::new(false);
/// a right click came before the page was ready: it opens as soon as it is
static PENDING: AtomicBool = AtomicBool::new(false);
/// where the right click was (physical pixels)
static ANCHOR: Mutex<(f64, f64)> = Mutex::new((0.0, 0.0));

/// Builds the menu window, hidden. Done when the pointer comes onto the icon, so a right click
/// a moment later finds it ready.
fn prepare(app: &AppHandle) {
    if app.get_webview_window(MENU).is_some() {
        return;
    }
    // the pointer moving over the icon asks many times: the menu is made once
    let Some(guard) = crate::ui::Building::claim(MENU) else { return };
    let app = app.clone();
    // built off the main thread: from there (tray events) Windows deadlocks
    std::thread::spawn(move || {
        let _guard = guard;
        if app.get_webview_window(MENU).is_some() {
            return;
        }
        let glass = app.state::<crate::settings::SettingsStore>().get().glass;
        let mut b = WebviewWindowBuilder::new(&app, MENU, WebviewUrl::App("index.html#tray".into()))
            .title("AniBlox")
            .inner_size(WIDTH, 360.0)
            .decorations(false)
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0))
            .shadow(true)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .focused(false);
        if glass {
            // the desktop behind the menu shows through, blurred (Windows 10 1903+ / 11)
            use tauri::window::{Effect, EffectsBuilder};
            b = b.effects(EffectsBuilder::new().effect(Effect::Acrylic).build());
        }
        match b.build() {
            Ok(w) => {
                crate::notify::round_corners(&w);
                w.on_window_event(|e| {
                    if let tauri::WindowEvent::Destroyed = e {
                        READY.store(false, Ordering::Relaxed);
                    }
                });
            }
            Err(e) => crate::util::log(format!("tray menu: {e}")),
        }
    });
}

fn open_menu(app: &AppHandle, x: f64, y: f64) {
    if let Some(w) = app.get_webview_window(MENU) {
        // a second right click closes it
        if w.is_visible().unwrap_or(false) {
            let _ = app.emit_to(MENU, "tray:close", ());
            return;
        }
    }
    if let Ok(mut a) = ANCHOR.lock() {
        *a = (x, y);
    }
    if READY.load(Ordering::Relaxed) && app.get_webview_window(MENU).is_some() {
        let _ = app.emit_to(MENU, "tray:open", state(app));
    } else {
        PENDING.store(true, Ordering::Relaxed);
        prepare(app);
    }
}

/// The page asks once it has loaded: should it open right away?
#[tauri::command]
pub fn tray_menu_ready(app: AppHandle) -> Option<TrayState> {
    READY.store(true, Ordering::Relaxed);
    PENDING.swap(false, Ordering::Relaxed).then(|| state(&app))
}

/// The page measured itself: size the window, put it next to the icon, show it.
#[tauri::command]
pub async fn tray_menu_place(app: AppHandle, height: f64) -> Res<()> {
    let Some(w) = app.get_webview_window(MENU) else { return Ok(()) };
    let (ax, ay) = ANCHOR.lock().map(|a| *a).unwrap_or((0.0, 0.0));
    let monitor = app.monitor_from_point(ax, ay).ok().flatten().or_else(|| app.primary_monitor().ok().flatten());
    let scale = monitor.as_ref().map(|m| m.scale_factor()).unwrap_or(1.0);
    let (pw, ph) = ((WIDTH * scale).round(), (height * scale).round());
    let gap = 10.0 * scale;
    let (left, top, right, bottom) = match &monitor {
        Some(m) => {
            let wa = m.work_area();
            (wa.position.x as f64, wa.position.y as f64, wa.position.x as f64 + wa.size.width as f64, wa.position.y as f64 + wa.size.height as f64)
        }
        None => (0.0, 0.0, 1920.0, 1080.0),
    };
    // above the pointer, its right edge near it (like the system menu); below it when the taskbar is on top
    let x = (ax - pw + 24.0 * scale).clamp(left + gap, (right - pw - gap).max(left + gap));
    let above = ay - ph - gap;
    let y = if above >= top + gap { above.min(bottom - ph - gap) } else { (ay + gap).min(bottom - ph - gap).max(top + gap) };
    let _ = w.set_size(tauri::PhysicalSize::new(pw as u32, ph as u32));
    let _ = w.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
    let _ = w.show();
    let _ = w.set_always_on_top(true);
    let _ = w.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn tray_menu_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(MENU) {
        let _ = w.hide();
    }
}

/// A menu item was clicked (the menu has already closed itself).
#[tauri::command]
pub async fn tray_menu_do(app: AppHandle, id: String) {
    if let Some(w) = app.get_webview_window(MENU) {
        let _ = w.hide();
    }
    on_menu(&app, &id);
}

/// The menu window doesn't keep AniBlox alive: once it is the only window left, it goes too.
pub fn drop_menu_if_alone(app: &AppHandle) {
    let others = app.webview_windows().keys().filter(|l| l.as_str() != MENU).count();
    if others == 0 {
        if let Some(w) = app.get_webview_window(MENU) {
            let _ = w.destroy();
        }
    }
}

pub fn create(app: &AppHandle) -> Res<()> {
    RU.store(app.state::<crate::settings::SettingsStore>().get().is_ru(), Ordering::Relaxed);
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("AniBlox")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                let _ = tray.app_handle().emit_to(MENU, "tray:close", ());
                crate::ui::open_main(tray.app_handle());
            }
            TrayIconEvent::Click { button: MouseButton::Right, button_state: MouseButtonState::Up, position, .. } => {
                open_menu(tray.app_handle(), position.x, position.y);
            }
            // the pointer is on the icon: get the menu ready before a right click
            TrayIconEvent::Enter { .. } => prepare(tray.app_handle()),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).ctx("Не удалось создать значок в трее")?;
    Ok(())
}

/// Tray menu items, also used by the hotkeys.
pub fn action(app: &AppHandle, id: &str) {
    on_menu(app, id)
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => crate::ui::open_main(app),
        "quit" => app.exit(0),
        "studio_last" => match crate::studio::open_last() {
            Ok(_) => {}
            Err(e) => tooltip(app, &e),
        },
        "studio_open" => {
            if let Err(e) = crate::studio::studio_open(None, None, None, None, None) {
                tooltip(app, &e);
            }
        }
        "rojo_stop" => {
            crate::studio::studio_rojo_stop();
            refresh(app);
        }
        "mode_play" => {
            let _ = app.state::<crate::settings::SettingsStore>().patch(serde_json::json!({ "mode": "play" }));
            let _ = app.emit("mode", "play");
            refresh(app);
        }
        _ if id.starts_with("acc:") => {
            if let Ok(acc) = id[4..].parse::<u64>() {
                let _ = crate::auth::switch_account(app.clone(), acc);
                if crate::procs::roblox_running() {
                    tooltip(app, if RU.load(Ordering::Relaxed) { "Аккаунт сменится при следующем заходе" } else { "The account changes on the next join" });
                }
            }
            refresh(app);
        }
        _ if id.starts_with("ff:") => {
            if crate::fflags::set_active(&id[3..]).is_ok() {
                let _ = app.emit("fflags", ());
                if crate::procs::roblox_running() {
                    tooltip(app, if RU.load(Ordering::Relaxed) { "Флаги включатся при следующем заходе" } else { "Flags apply on the next join" });
                }
            }
            refresh(app);
        }
        "kill" => {
            let app = app.clone();
            std::thread::spawn(move || {
                close_roblox(true);
                refresh(&app);
            });
        }
        "rejoin" | "hop" | "play" => {
            let Some(t) = target(app) else { return };
            let app = app.clone();
            let id = id.to_string();
            tauri::async_runtime::spawn(async move {
                let allowed = app.state::<crate::settings::SettingsStore>().get().join_friends;
                let link = match id.as_str() {
                    "rejoin" => t.job.as_deref().map(|j| launch::deep_link(t.place, Some(j), None)),
                    // "another server" and "play": a random server, not a friend's unless allowed
                    _ => {
                        let exclude = if id == "hop" { t.job.as_deref() } else { None };
                        match crate::servers::pick(t.place, exclude, &allowed).await {
                            Ok(Some(job)) => Some(launch::deep_link(t.place, Some(&job), None)),
                            Ok(None) if id == "play" => Some(launch::deep_link(t.place, None, None)),
                            Ok(None) => {
                                tooltip(&app, if RU.load(Ordering::Relaxed) { "Свободных серверов не нашлось" } else { "No free servers found" });
                                None
                            }
                            Err(e) => {
                                tooltip(&app, &e);
                                None
                            }
                        }
                    }
                };
                let Some(link) = link else { return };
                // Roblox closes the old window by itself when a new game starts. With several
                // windows allowed it doesn't, so then the old one is closed first.
                let multi = app.state::<crate::settings::SettingsStore>().get().multi_instance;
                if multi && crate::procs::roblox_running() {
                    let _ = tauri::async_runtime::spawn_blocking(|| close_roblox(false)).await;
                }
                launch::start(&app, Some(link), true);
            });
        }
        _ => {}
    }
}

/// A short message from a tray action: an AniBlox pop-up in the corner (not the grey tray tooltip).
fn tooltip(app: &AppHandle, text: &str) {
    crate::notify::info(app, text.to_string());
}

/// Closes Roblox the way the window's X does (taskkill without /F asks it to close).
/// `force`: if it is still there after 5 seconds (hung), end it for good.
/// Closes Roblox (for a rejoin when several windows are allowed).
pub fn close_roblox_now() {
    close_roblox(false)
}

fn close_roblox(force: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let kill = |hard: bool| {
            for pid in crate::procs::roblox_pids() {
                let mut c = std::process::Command::new("taskkill");
                if hard {
                    c.arg("/F");
                }
                let _ = c.args(["/PID", &pid.to_string()]).creation_flags(0x0800_0000).status(); // no console window
            }
        };
        let gone = || (0..25).any(|_| {
            std::thread::sleep(Duration::from_millis(200));
            !crate::procs::roblox_running()
        });
        kill(false);
        if !gone() && force {
            kill(true);
            gone();
        }
    }
    #[cfg(not(windows))]
    let _ = force;
}

/// Language of the tray's short messages (the menu itself follows the interface).
#[tauri::command]
pub fn tray_lang(app: AppHandle, lang: String) -> Res<()> {
    RU.store(lang == "ru", Ordering::Relaxed);
    refresh(&app);
    Ok(())
}
